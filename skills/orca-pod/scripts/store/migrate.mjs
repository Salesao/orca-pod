import fs from 'node:fs';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mergeInstructions,publishInstructions } from '../../../orca-pod-setup/scripts/ensure-project-instructions.mjs';
import { localPath } from '../memory-files.mjs';
import { digest } from './project.mjs';
import { check, paths, stat, fileHash, load, save, witness } from './recovery-files.mjs';
import { backup, verifyBundle, meta } from './recovery-snapshots.mjs';
import { treeList, readAgents, inspectTree, copyLegacy, lockTree } from './migrate-inventory.mjs';
import { verifySearch } from './search-index.mjs';
import { search, reindex } from './search.mjs';
import { syncWiki } from './wiki.mjs';

const json=JSON.stringify;
const directory='.orca-pod/memory';
function statements(text) {
  // Conservatively split complete lines/sentences. An agent can subdivide a
  // compound statement via explicit source spans; imported claims are not
  // given the evidentiary status of a newly witnessed test or user answer.
  const body=text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,'');
  const result=[];
  let pos=text.length-body.length;
  for (const match of body.matchAll(/[^\n\r]+/gu)) {
    const line=match[0];
    if (/^\s*(#|$)/.test(line) || /^- \[.+\]\(.+\) — /.test(line)) continue;
    for (const sentence of line.matchAll(/.+?(?:[.!?](?=\s+|$)|$)/gu)) {
      const value=sentence[0].trim();
      if (value) result.push({text:value,from:pos+match.index+sentence.index+sentence[0].indexOf(value)});
    }
  }
  return result;
}
function prepare(rows,annotations=[]) {
  const sources=[], items=[], tasks=[];
  let applied=0;
  function append(row,path,fragment,text,subject,kind,observedAt,meta,permanent=false,missing=[]) {
    const {treeId}=row.tree, source='legacy:'+treeId+':'+path;
    const assignments=annotations.filter(x=>x.treeId===treeId && x.path===path && x.fragment===fragment);
    if (assignments.length) {
      applied++;
      check(assignments.length===1 && Array.isArray(assignments[0].parts) && assignments[0].parts.length>0 &&
        assignments[0].parts.every(p=>typeof p.text==='string' && p.text.trim()) &&
        assignments[0].parts.map(p=>p.text).join('')===text,'INCOMPLETE_AGENT_MAPPING');
    }
    const parts=assignments.length ? assignments[0].parts : [{text}];
    for (const [part,note] of parts.entries()) {
      const fragmentId=fragment+'.'+part;
      items.push({command:'publish',subject:note.subject||subject,text:note.text.trim(),kind,scope:{treeId},
        retention:permanent?'PERMANENT':'PERSISTENT',state:'CANDIDATE',validFrom:null,
        evidence:[{type:'migration',source,fragmentId,fragment:note.text.trim(),method:'imported',observedAt,
          revision:row.descriptor.files.find(f=>f.path===path).sha256},
          ...missing.map(file=>({type:'legacy-file',source:file,origin:source,fragmentId,method:'imported',observedAt}))]});
      sources.push({treeId,path,fragmentId,meta});
    }
  }
  for(const row of rows) {
    for(const page of row.pages) {
      const adr=page.metadata.type==='delta';
      const title=page.text.match(/^# (.+)$/m)?.[1]||page.path;
      const fragments=statements(page.text);
      for(const {text,from} of fragments) append(row,page.path,'offset:'+from,text,title,
        adr?'decision':'observation',page.metadata.date||page.metadata.updated,page.metadata,adr);
    }
    for(const record of row.records) {
      const path=directory+'/records/'+record.taskId+'.json';
      const first=items.length;
      const missing=row.descriptor.missingSources.filter(m=>m.record===path);
      for(const [index,item] of record.items.entries()) {
        // A missing pipeline report affects the whole task. File citations
        // on individual items must never taint their siblings.
        const files=new Set(missing.filter(m=>m.item===null||m.item===index).map(m=>m.source));
        // A task title can paraphrase a single item. Keep it on the task
        // instead of copying it into every independently erasable claim.
        append(row,path,'item:'+index,item.text,'Task '+record.taskId+', item '+(index+1),item.kind,record.recordedAt,
          {taskId:record.taskId,basis:item.basis},item.kind==='decision',[...files]);
      }
      tasks.push({first,end:items.length,record,treeId:row.tree.treeId});
    }
  }
  check(applied===annotations.length,'UNUSED_AGENT_MAPPING');
  return {items,sources,tasks};
}
function register(db,rows,plan,result) {
  const {event}=meta(db);
  check(result.items?.length===plan.sources.length,'MAPPING_INCOMPLETE');
  for(const row of rows) {
    const setting=row.descriptor.setting;
    db.prepare(`INSERT INTO settings(tree_id,setting,profiles) VALUES(?,?,'{}')
      ON CONFLICT(tree_id) DO UPDATE SET setting=excluded.setting`).run(row.tree.treeId,json(setting.reason?{mode:'basic'}:setting));
  }
  for(const [index,source] of plan.sources.entries()) {
    const v=result.items[index].id;
    db.prepare(`UPDATE evidence SET tree_id=? WHERE type IN ('migration','legacy-file') AND id IN (
      SELECT evidence_id FROM support WHERE version_id=?)`).run(source.treeId,v);
    db.prepare('INSERT INTO migration_sources VALUES(?,?,?,?,?,?)')
      .run(randomUUID(),source.treeId,source.path,source.fragmentId,v,json(source.meta));
  }
  for(const {first,end,record,treeId} of plan.tasks) {
    const id=treeId+':'+record.taskId;
    db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,?,?)').run(id,event,treeId,null,'legacy','migration',json(record));
    for (const v of result.items.slice(first,end)) db.prepare('INSERT OR IGNORE INTO task_versions VALUES(?,?)').run(id,v.id);
  }
  verifySearch(db);
  for(const row of rows) {
    check(json(inspectTree(row.tree).descriptor)===json(row.descriptor),'SOURCE_CHANGED_BEFORE_COMMIT');
  }
}
async function trialRead(db,ctx,pairs,registry) {
  const tests=[];
  for(const {tree,d} of pairs) {
    const current={
      ...ctx,...tree,mode:d.setting.mode,setting:d.setting,requestId:randomUUID(),
      task:'migration-'+randomUUID(),check(){
        check(meta(db).generation===ctx.generation && witness(ctx,'deletions').revision===registry.revision,
          'STALE_MIGRATION');
      }
    };
    const source=db.prepare('SELECT version_id FROM migration_sources WHERE tree_id=? LIMIT 1').get(tree.treeId);
    if(source) {
      const row=await search(db,current,{command:'show',value:source.version_id,candidates:true,detail:'ids'});
      check(row.result[0]?.id===source.version_id,'MIGRATION_READ_FAILED');
    }
    const result=await reindex(db,current,{all:false});
    tests.push({treeId:tree.treeId,read:source?'verified':'empty',selection:d.setting.mode,
      mode:result.mode,reason:result.reason,vectors:result.vectors,partial:result.partial});
  }
  return tests;
}
function checkOriginal(tree,descriptor,allowMissing) {
  for (const file of descriptor.files) {
    const source=localPath(tree.root,file.path,{kind:'file',allowMissing});
    if (allowMissing && !fs.existsSync(source)) continue;
    check(fileHash(source)===file.sha256,'LEGACY_SOURCE_CHANGED');
  }
  const bytes=readAgents(tree), hash=bytes && digest(bytes);
  check(hash===descriptor.original || hash===descriptor.next,'MANUAL_INSTRUCTIONS_CHANGED');
}
function cleanTree(tree,descriptor) {
  checkOriginal(tree,descriptor,true);
  for (const file of descriptor.files) {
    const source=localPath(tree.root,file.path,{kind:'file',allowMissing:true});
    const pending=join(dirname(source),'.retiring-'+digest(file.path));
    if (stat(source,false,true)) {
      check(!stat(pending,false,true) && fileHash(source)===file.sha256,'LEGACY_SOURCE_CHANGED');
      fs.renameSync(source,pending);
    }
    if (stat(pending,false,true)) {
      if (fileHash(pending)!==file.sha256) {
        if (!stat(source,false,true)) fs.renameSync(pending,source);
        throw Error('LEGACY_SOURCE_CHANGED');
      }
      fs.unlinkSync(pending);
    }
  }
}
function removeEmpty(tree,descriptor) {
  const dirs=new Set([directory,directory+'/.index',directory+'/records',directory+'/deltas']);
  for (const item of descriptor.files) {
    let path=item.path;
    while ((path=path.slice(0,path.lastIndexOf('/'))).length>directory.length) dirs.add(path);
  }
  for (const name of [...dirs].sort((a,b)=>b.length-a.length)) {
    try { fs.rmdirSync(localPath(tree.root,name,{kind:'directory'})); }
    catch (e) { if (!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code)) throw e; }
  }
}
export async function migration(db,ctx,q,write) {
  check(q.apply===true && ['standalone','implementer'].includes(ctx.role),'MANUAL_MIGRATION_ONLY');
  const {migration:file,backups}=paths(ctx);
  const registry=witness(ctx,'deletions');
  check(!registry.pending,'CLEANUP_INCOMPLETE');
  let state=stat(file,false,true) ? load(file) : {projectId:ctx.projectId,phase:'requested'};
  check(state.projectId===ctx.projectId,'WRONG_PROJECT');
  function mark(phase,fields={}) {
    state={...state,...fields,phase};
    save(file,state);
    ctx.fault?.('migration-'+phase);
  }
  const {trees:all,unavailable}=treeList(ctx);
  const trees=all.filter(t=>!(state.done||[]).includes(t.treeId));
  if (!trees.length && state.phase==='complete') return {operation:'apply',index:'unchanged',phase:'complete',unavailable};
  check(trees.length,'NO_LEGACY_MEMORY');
  const acquired=[];
  try {
    for (const tree of trees) acquired.push(lockTree(ctx,tree));
    if (state.phase==='prepared' && db.prepare('SELECT 1 FROM operations WHERE id=?').get(state.op)) mark('imported');
    if (!['imported','switched'].includes(state.phase)) {
      const rows=trees.map(tree=>inspectTree(tree));
      const descriptors=rows.map(row=>row.descriptor);
      const space=fs.statfsSync(backups);
      check(space.bavail*space.bsize>descriptors.flatMap(d=>d.files).reduce((s,f)=>s+f.bytes,0)*5+1048576,
        'INSUFFICIENT_SPACE');
      ctx.fault?.('migration-inventory');
      if (meta(db).event>0) backup(db,ctx,'Full');
      const original=backup(db,ctx,'Full',{legacy:dir=>copyLegacy(dir,rows),preserve:true});
      const plan=prepare(rows,q.annotations);
      const op='migration-'+randomUUID();
      mark('prepared',{descriptors,op,before:original.backupId,count:plan.items.length,
        from:descriptors[0].from,done:state.done??[]});
      // This metadata table is part of schema 1 and must exist in the
      // independent base before the first session capturing its rows.
      ctx.migrating=true;
      try {
        write({command:'batch',operationId:op,generation:ctx.generation,items:plan.items},
          {beforeCommit:(db,result)=>register(db,rows,plan,result)});
      } finally { ctx.migrating=false; }
      mark('imported');
    }
    const pairs=state.descriptors.map(d=>{
      const tree=trees.find(t=>t.treeId===d.treeId);
      check(tree,'MISSING_MIGRATING_TREE');
      return {tree,d};
    });
    if (state.phase==='imported') {
      verifyBundle(ctx,state.before,registry);
      const wiki=syncWiki(db,ctx);
      check(!wiki.pending && !wiki.conflicts,'WIKI_CONFLICT');
      const diagnostics=await trialRead(db,ctx,pairs,registry);
      verifySearch(db);
      for(const {tree,d} of pairs) {
        checkOriginal(tree,d,false);
        const old=readAgents(tree);
        const next=mergeInstructions(old);
        check(digest(next)===d.next,'MANUAL_INSTRUCTIONS_CHANGED');
        publishInstructions({cwd:tree.root,expected:old,next});
      }
      const after=backup(db,ctx,'Full',{preserve:true});
      for (const {tree,d} of pairs) checkOriginal(tree,d,false);
      mark('switched',{after:after.backupId,wiki,diagnostics});
    }
    verifyBundle(ctx,state.after,registry);
    for(const {tree,d} of pairs) cleanTree(tree,d);
    ctx.fault?.('migration-cleaned');
    const mappings=db.prepare('SELECT fragment_id,version_id FROM migration_sources WHERE tree_id=? AND path=? ORDER BY rowid');
    const inventory=pairs.flatMap(({d})=>d.files.map(({path,kind})=>{
      const versions=mappings.all(d.treeId,path);
      const reason=versions.length ? undefined : kind==='derived' ? 'Rebuilt from primary sources'
        : kind==='record' ? 'Preserved as task history' : 'Structure or navigation only, original in legacy Full';
      return {treeId:d.treeId,path,versions,reason};
    }));
    const result={operation:'apply',inventory,phase:'complete',index:'transferred',before:state.before,after:state.after,
      instructions:pairs[0].d.instructions,resetSelection:!!pairs[0].d.setting.reason,
      imported:state.count,unavailable,diagnostics:state.diagnostics,trees:pairs.map(({d})=>({treeId:d.treeId,mode:d.setting.mode,
        records:d.records,files:d.files.length,missingSources:d.missingSources?.length??0}))};
    const done=[...state.done,...pairs.map(({tree})=>tree.treeId)];
    save(file,{projectId:ctx.projectId,phase:'complete',done,before:state.before,after:state.after});
    for (const release of acquired.splice(0)) release();
    for(const {tree,d} of pairs) removeEmpty(tree,d);
    return result;
  } finally { for(const release of acquired.reverse()) release(); }
}
