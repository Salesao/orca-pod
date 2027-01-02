import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {atomic,checkPath,secureDir,digest} from './project.mjs';
import {read as bytes,flush} from './recovery-files.mjs';

const read=file=>checkPath(file)?bytes(file).toString('utf8'):null;
const label=s=>s.replace(/[\r\n\[\]<>]/g,' ');

// Hold the actual previous inode until publication succeeds. A check followed
// by rename(temp, file) can discard a save made during the temp file fsync.
function recoverCapture(file) {
  const capture=file+'.previous';
  if(!checkPath(capture)) return;
  if(!checkPath(file)) {
    fs.linkSync(capture,file);
    fs.unlinkSync(capture);
    flush(dirname(file));
  } else if(read(capture)===read(file)) {
    fs.unlinkSync(capture);
  } else throw Error('Concurrent Wiki edit; compare the .previous copy');
}
export function publishWiki(file,manual,next,ctx={}) {
  const capture=file+'.previous';
  if(checkPath(capture)) throw Error('Concurrent Wiki edit; compare the .previous copy');
  ctx.fault?.('wiki-before-capture',file);
  if(manual===null) return atomic(file,next,true);
  checkPath(file);
  fs.renameSync(file,capture);
  try {
    flush(dirname(file));
    if(read(capture)!==manual) throw Error('Concurrent Wiki edit; retry');
    ctx.fault?.('wiki-after-capture',file);
    if(next!==null) atomic(file,next,true);
    else if(checkPath(file)) throw Error('Concurrent Wiki edit; retry');
    if(read(capture)!==manual) throw Error('Concurrent Wiki edit; compare the .previous copy');
    fs.unlinkSync(capture);
    flush(dirname(file));
  } catch(e) {
    // Never replace a new editor save. Keep both versions on collision.
    if(!checkPath(file)) recoverCapture(file);
    throw e;
  }
}
function merge(base,manual,next) {
  const b=base.split('\n'),m=manual.split('\n'),n=next.split('\n');
  // Generated links can add or remove lines after the editable part.
  if(b.length!==m.length || !m[0].startsWith('<!-- ')) return null;
  for(let i=0;i<b.length;i++) if(m[i]!==b[i]){
    if(i===0 || n[i]===undefined || n[i]!==b[i] && n[i]!==m[i]) return null;
    n[i]=m[i];
  }
  return n.join('\n');
}
export function render(db,v) {
  const scope=db.prepare('SELECT scope,state,flags FROM applicability WHERE version_id=? AND until IS NULL').all(v.id);
  const links=db.prepare('SELECT l.type,v.knowledge_id id FROM links l JOIN versions v ON v.id=l.dst WHERE l.src=?').all(v.id);
  const sources=db.prepare('SELECT source,path,available FROM support JOIN evidence e ON e.id=evidence_id WHERE version_id=?').all(v.id);
  return ['<!-- '+v.knowledge_id+' '+v.id+' -->','# '+label(v.subject),'',v.text,'',v.rationale,'',
    ...scope.map(a=>'- '+a.state+' '+a.scope+' '+a.flags),
    ...sources.map(e=>'- '+(e.available?'Source':'Unavailable')+' `'+label(e.path||e.source)+'`'),
    ...links.map(l=>'- ['+l.type+']('+l.id+'.md)'),'', '[Index](index.md)',''].join('\n');
}
export function syncWiki(db,ctx,ids=null) {
  const dir=secureDir(join(ctx.dir,'wiki'));
  const out={exported:0,pending:0,conflicts:0};
  const get=db.prepare('SELECT * FROM wiki WHERE knowledge_id=?');
  const latest=db.prepare('SELECT * FROM versions WHERE knowledge_id=? ORDER BY event DESC,rowid DESC LIMIT 1');
  const set=db.prepare('INSERT OR REPLACE INTO wiki VALUES(?,?,?,?,?)');
  for(const id of ids||db.prepare('SELECT id FROM knowledge').all().map(row=>row.id)) {
    const v=latest.get(id);
    if(!v) continue;
    const file=join(dir,id+'.md'), page=get.get(id);
    recoverCapture(file);
    const manual=read(file), next=render(db,v);
    if(page && manual!==null && digest(manual)===page.hash && next===page.base && !page.pending) continue;
    const changed=page ? manual===null || digest(manual)!==page.hash || page.pending : manual!==null && manual!==next;
    let pending=null,final=next;
    if(changed && manual!==next) {
      out.pending++;
      pending=JSON.stringify({deleted:manual===null,manual,base:page?.version_id});
      const combined=page && manual!==null ? merge(page.base,manual,next):null;
      if(combined===null){
        out.conflicts++;
        const proposal=join(dir,id+'-'+digest(next).slice(0,12)+'.proposal.md');
        if(!checkPath(proposal)) atomic(proposal,next,true);
        set.run(id,page?.version_id||v.id,page?.base||next,page?.hash||digest(next),pending);
        continue;
      }
      final=combined;
    }
    if(final!==manual) {
      publishWiki(file,manual,final,ctx);
      out.exported++;
    }
    set.run(id,v.id,next,digest(next),pending);
  }
  if(!ids) {
    const file=join(dir,'index.md');
    recoverCapture(file);
    const old=read(file);
    const list=db.prepare('SELECT id,subject,kind FROM knowledge ORDER BY kind,subject,id').all();
    const body=['# Project memory','',...list.map(k=>'- '+label(k.kind)+' ['+label(k.subject)+']('+k.id+'.md)'),''].join('\n');
    const header='<!-- generated '+digest(body)+' -->\n';
    if(old!==header+body) {
      if(old!==null && !old.startsWith('<!-- generated '+digest(old.slice(old.indexOf('\n')+1))+' -->\n')) out.conflicts++;
      else publishWiki(file,old,header+body,ctx);
    }
  }
  return out;
}
