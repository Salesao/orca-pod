import {randomUUID} from 'node:crypto';
import {readLocalFile} from '../memory-files.mjs';
import {digest} from './project.mjs';
import {register,normalize} from './attributes.mjs';
import {indexVersion} from './search-index.mjs';

const json=JSON.stringify;
const now=()=>new Date().toISOString();
const date=value=>{
  if(value===null) return null;
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)||
     !Number.isFinite(Date.parse(value)) || new Date(value.slice(0,10)).toISOString().slice(0,10)!==value.slice(0,10))
    throw Error('Invalid timestamp');
  return new Date(value).toISOString();
};
export function scopeKey(scope) {
  if(!scope || Array.isArray(scope)||typeof scope!=='object'||!Object.keys(scope).length) throw Error('Explicit scope required');
  const entries=Object.entries(scope).sort();
  if(Object.hasOwn(scope,'project') && scope.project!==true) throw Error('Invalid project scope');
  for(const [key,value] of entries)
    if(!/^[a-zA-Z][a-zA-Z0-9_]{0,48}$/.test(key)||!(typeof value==='string' && value.length || Number.isFinite(value) || typeof value==='boolean')) throw Error('Invalid scope');
  return json(Object.fromEntries(entries));
}
const intersects=(a,b)=>Object.keys(a).every(k=>!Object.hasOwn(b,k)||a[k]===b[k]);
const within=(scope,outer)=>Object.entries(outer).every(([k,v])=>k==='project'||scope[k]===v);
const overlaps=(a,b)=> (!a.valid_to||!b.valid_from||a.valid_to>b.valid_from) &&
  (!b.valid_to||!a.valid_from||b.valid_to>a.valid_from);
const local=(s,ctx)=>['treeId','branch','revision'].every(k=>!Object.hasOwn(s,k)||s[k]===ctx[k]);
const version=(db,id)=>db.prepare('SELECT * FROM versions WHERE id=?').get(id);
const current=(db,id)=>db.prepare('SELECT * FROM applicability WHERE version_id=? AND until IS NULL').all(id);
const point=(ctx,q)=>Math.min(ctx.snapshot??Number.MAX_SAFE_INTEGER,q.knownAt??Number.MAX_SAFE_INTEGER);
export function applicable(ctx,q,alias='a') {
  const n=point(ctx,q);
  if(!Number.isSafeInteger(n)||n<0) throw Error('Invalid event snapshot');
  const fields=[alias+'.since<=?', '('+alias+'.until IS NULL OR '+alias+'.until>?)'];
  const params=[n,n];
  const scope={...q.scope,treeId:ctx.treeId};
  for(const field of ['branch','revision']) {
    if(ctx[field]) scope[field]=ctx[field];
    else {delete scope[field]; fields.push(alias+".scope->>'"+field+"' IS NULL");}
  }
  for(const [k,v] of Object.entries(JSON.parse(scopeKey(scope)))) {
    fields.push('('+alias+'.scope->>? IS NULL OR '+alias+'.scope->>?=?)');
    params.push(k,k,typeof v==='boolean'?Number(v):v);
  }
  if(!q.history) {
    const t=date(q.at??now());
    fields.push('('+alias+'.valid_from IS NULL OR '+alias+'.valid_from<=?)','('+alias+'.valid_to IS NULL OR '+alias+'.valid_to>?)');
    params.push(t,t);
    fields.push('('+alias+".state IN ('ACTIVE'"+(q.candidates||q.proposals||q.kind==='proposal'?",'CANDIDATE'":"")+
      ") OR ("+alias+".state='SUPERSEDED' AND "+alias+'.valid_to IS NOT NULL))');
    // Keep an exception in force through further changes of its successor.
    fields.push(`NOT EXISTS (SELECT 1 FROM links l
      WHERE l.dst=${alias}.version_id AND l.type IN ('SUPERSEDES','CORRECTS') AND l.event<=?
      AND NOT EXISTS (SELECT 1 FROM json_each(l.scope) j WHERE j.key<>'project'
        AND json_extract(?,'$.'||j.key) IS NOT j.value)
      AND EXISTS (WITH RECURSIVE successors(id) AS (
        SELECT l.src UNION SELECT edge.src FROM successors s JOIN links edge ON edge.dst=s.id
        WHERE edge.type IN ('SUPERSEDES','CORRECTS') AND edge.event<=?
          AND NOT EXISTS (SELECT 1 FROM json_each(edge.scope) j WHERE j.key<>'project'
            AND json_extract(?,'$.'||j.key) IS NOT j.value))
        SELECT 1 FROM successors s JOIN applicability r ON r.version_id=s.id
        WHERE r.since<=? AND (r.until IS NULL OR r.until>?) AND r.state IN ('ACTIVE','SUPERSEDED')
          AND (r.valid_from IS NULL OR r.valid_from<=?) AND (r.valid_to IS NULL OR r.valid_to>?)
          AND NOT EXISTS (SELECT 1 FROM json_each(r.scope) j WHERE j.key<>'project'
            AND json_extract(?,'$.'||j.key) IS NOT j.value)))`);
    params.push(n,json(scope),n,json(scope),n,n,t,t,json(scope));
  }
  return {sql:fields.join(' AND '),params};
}
export function visibility(db,ctx,q) {
  const {sql,params}=applicable(ctx,q);
  let where='EXISTS(SELECT 1 FROM applicability a WHERE a.version_id=v.id AND '+sql+')';
  if(q.kind) {where+=' AND v.kind=?';params.push(q.kind);}
  if(ctx.changesOnly) where+=` AND v.kind NOT IN ('plan','report','verdict','proposal','task')
    AND NOT EXISTS(SELECT 1 FROM support s JOIN evidence e ON s.evidence_id=e.id WHERE s.version_id=v.id AND
      (e.type IN ('plan','report','migration') OR e.path LIKE 'docs/superpowers/%' OR e.path LIKE '.orca-pod/reports/%'
        OR e.source LIKE '%/reports/%' OR e.source LIKE '%/plans/%'))`;
  return {sql:where,params};
}
export function assertKnowledgeScope(db,ctx,id) {
  const allowed=visibility(db,ctx,{history:true});
  if(!db.prepare('SELECT 1 FROM versions v WHERE v.knowledge_id=? AND '+allowed.sql).get(id,...allowed.params))
    throw Error('VERSION_CONFLICT: target outside scope');
}
export function hydrate(db,ctx,q,id) {
  const filter=visibility(db,ctx,q);
  const v=db.prepare('SELECT v.*,k.retention,k.pinned FROM versions v JOIN knowledge k ON v.knowledge_id=k.id WHERE v.id=? AND '+filter.sql).get(id,...filter.params);
  if(!v) return null;
  const n=point(ctx,q), where=applicable(ctx,q);
  const scopes=db.prepare('SELECT * FROM applicability a WHERE version_id=? AND '+where.sql+' ORDER BY since DESC').all(id,...where.params);
  const a=scopes[0];
  const evidence=db.prepare('SELECT e.* FROM support s JOIN evidence e ON s.evidence_id=e.id WHERE version_id=? AND event<=?').all(id,n);
  if(n<Number.MAX_SAFE_INTEGER) {
    for(const e of evidence) Object.assign(e,db.prepare('SELECT path,available FROM source_history WHERE evidence_id=? AND event<=? ORDER BY event DESC LIMIT 1').get(e.id,n));
    Object.assign(v,db.prepare('SELECT retention,pinned FROM policy_history WHERE knowledge_id=? AND event<=? ORDER BY event DESC LIMIT 1').get(v.knowledge_id,n));
  }
  const disputes=db.prepare('SELECT id,src,dst,scope,owner,next FROM disputes WHERE (src=? OR dst=?) AND event<=? AND (closed IS NULL OR closed>?)').all(id,id,n,n)
    .filter(d=>local(JSON.parse(d.scope),ctx)&&intersects(JSON.parse(d.scope),q.scope||{}));
  if(ctx.changesOnly || ctx.snapshot!=null || disputes.length) {
    const allowed=visibility(db,ctx,{...q,kind:undefined,history:!!q.history});
    const visible=db.prepare('SELECT 1 FROM versions v WHERE v.id=? AND '+allowed.sql);
    if(v.previous && !visible.get(v.previous,...allowed.params)) v.previous=null;
    for(let i=disputes.length-1;i>=0;i--)
      if(['src','dst'].some(field=>!visible.get(disputes[i][field],...allowed.params))) disputes.splice(i,1);
  }
  const flags=JSON.parse(a.flags).filter(flag=>flag!=='DISPUTED'||disputes.length);
  if(ctx.stale?.has(id) && q.knownAt==null) {
    for(const source of evidence) if(ctx.unavailable.has(source.id)) source.available=0;
    if(!flags.includes('NEEDS_REVIEW')) flags.push('NEEDS_REVIEW');
  }
  const state=!q.history && a.state==='SUPERSEDED'?'ACTIVE':a.state;
  return {...v,attributes:JSON.parse(v.attributes),scope:JSON.parse(a.scope),scopes:scopes.map(x=>JSON.parse(x.scope)),
    valid_from:a.valid_from,valid_to:a.valid_to,state,flags,score:a.score,reason:a.reason,evidence,disputes,
    applicable:state==='ACTIVE'&&!flags.some(f=>['DISPUTED','NEEDS_REVIEW'].includes(f))};
}
function transition(db,a,event,patch) {
  db.prepare('UPDATE applicability SET until=? WHERE id=?').run(event,a.id);
  const b={...a,...patch};
  db.prepare('INSERT INTO applicability VALUES(?,?,?,?,?,?,NULL,?,?,?,?,?)')
    .run(randomUUID(),a.version_id,b.scope,b.valid_from,b.valid_to,event,b.state,b.flags,b.score,b.reason,b.prior);
}
function assess(db,id,event,why,extra=[],remove=[]) {
  const evidence=db.prepare('SELECT e.* FROM support JOIN evidence e ON evidence_id=e.id WHERE version_id=?').all(id);
  const grounds=[...new Set(evidence.filter(e=>e.available && !['imported','duplicate'].includes(e.method)).map(e=>e.origin))].sort();
  for(const a of current(db,id)) {
    const flags=new Set([...JSON.parse(a.flags),...extra]);
    for(const f of remove) flags.delete(f);
    if(evidence.some(e=>!e.available)) flags.add('SOURCE_MISSING'); else flags.delete('SOURCE_MISSING');
    if(!grounds.length || extra.includes('NEEDS_REVIEW')) flags.add('NEEDS_REVIEW');
    const direct=evidence.some(e=>e.available&&['observed','tested','verified','user'].includes(e.method));
    const score=Math.max(0,Math.min(100,(grounds.length?35:0)+(direct?25:0)+Math.min(25,10*grounds.length)+
      (flags.has('USER_CONFIRMED')?15:0)-(flags.has('DISPUTED')?35:0)-(flags.has('NEEDS_REVIEW')?20:0)));
    const reason=why+'; independent='+grounds.length+'; direct='+direct+'; flags='+[...flags].join(',');
    db.prepare('INSERT INTO assessments VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(),id,event,a.score,score,1,reason,json(grounds));
    transition(db,a,event,{flags:json([...flags]),score,reason});
  }
}
function attach(db,ctx,v,items,event) {
  for(const e of items) {
    if(!e || typeof e!=='object') throw Error('Invalid evidence');
    const source=e.source||e.path;
    if(typeof source!=='string'||!source.trim()) throw Error('Evidence source required');
    const path=e.path??null;
    const missing=e.type==='legacy-file';
    if(missing && (!ctx.migrating || path!==null || e.method!=='imported')) throw Error('Reserved legacy reference');
    if(path && /(^|\/)(?:\.env(?:\..*)?|\.git|\.ssh|credentials|id_rsa)(?:\/|$)|\.(?:pem|p12|key)$/i.test(path)) throw Error('Sensitive source excluded');
    const data=path?readLocalFile(ctx.root,path):null;
    if(data && e.fragment && !data.toString('utf8').includes(e.fragment)) throw Error('Source fragment changed');
    // The historical citation has no known bytes. Do not bind a future
    // file at the same path or the current checkout's revision to it.
    const revision=missing?null:data?digest(data):e.revision||ctx.revision||null;
    if(data && e.revision && e.revision!==revision) throw Error('Source revision mismatch');
    const origin=e.origin||source, method=e.method||'reported';
    if(method==='user'&&!ctx.userApproved) throw Error('Unverified user event');
    const fragmentId=String(e.fragmentId??(v.subject+':'+v.kind));
    const id=digest(json([source,revision,fragmentId,origin,ctx.treeId,e.fragment||null,method]));
    db.prepare('INSERT OR IGNORE INTO evidence VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,e.type||'reference',source,origin,path,revision,fragmentId,e.fragment||null,date(e.observedAt||now()),method,missing?0:1,ctx.treeId,null);
    db.prepare('INSERT OR IGNORE INTO source_history SELECT id,?,path,available FROM evidence WHERE id=?').run(event,id);
    db.prepare('INSERT OR IGNORE INTO support VALUES(?,?,?)').run(v.id,id,event);
  }
}
function link(db,src,dst,type,scope,reason,event) {
  if(!['EXTENDS','CONTRADICTS','RELATED_TO','DEPENDS_ON','CORRECTS','SUPERSEDES'].includes(type)||src===dst||!reason) throw Error('Invalid link or self replacement');
  if(type==='CONTRADICTS') {
    const area=JSON.parse(scope);
    if(!current(db,src).some(a=>a.state==='ACTIVE' && within(area,JSON.parse(a.scope)) &&
      current(db,dst).some(b=>b.state==='ACTIVE' && within(area,JSON.parse(b.scope)) && overlaps(a,b))))
      throw Error('Disjoint scope or time');
  }
  db.prepare('INSERT OR IGNORE INTO links VALUES(?,?,?,?,?,?)').run(src,dst,type,scope,reason,event);
  if(type==='CONTRADICTS') {
    const [left,right]=[src,dst].sort();
    const inserted=db.prepare('INSERT OR IGNORE INTO disputes VALUES(?,?,?,?,?,?,?,NULL,NULL)').run(randomUUID(),left,right,scope,'agent','New primary evidence',event);
    if(!inserted.changes) return;
    for(const id of [src,dst]) assess(db,id,event,reason,['DISPUTED']);
  }
}
// A migration publishes only undated, attribute-free candidates. Index exact
// peers once per transaction, including pre-existing candidates when adding
// another tree. A long diary may have thousands of entries under one title.
function migrationPeers(db) {
  const peers=new Map();
  for(const row of db.prepare(`SELECT v.id,v.knowledge_id,v.subject,v.kind,v.text,a.scope FROM versions v
    JOIN applicability a ON a.version_id=v.id WHERE a.until IS NULL AND a.state='CANDIDATE'
    AND v.attributes='{}' ORDER BY v.event,v.rowid`).iterate()) {
    const key=json([row.subject,row.kind,row.text,row.scope]);
    if(!peers.has(key)) peers.set(key,row);
  }
  return peers;
}
function publish(db,ctx,q,event) {
  const {subject,text,kind='observation',evidence=[]}=q;
  if(q.relation && !['DUPLICATES','CONFIRMS','EXTENDS','SUPERSEDES','CORRECTS','CONTRADICTS','DEPENDS_ON','RELATED_TO','INDEPENDENT'].includes(q.relation))
    throw Error('Unknown relation');
  if(q.relation && q.relation!=='INDEPENDENT' && !q.expectedVersion) throw Error('VERSION_CONFLICT: explicit predecessor required');
  if(![subject,text,kind].every(s=>typeof s==='string' && s.trim())||!Array.isArray(evidence)) throw Error('Subject, kind, text and evidence required');
  if(q.state && !['ACTIVE','CANDIDATE'].includes(q.state)) throw Error('Invalid initial state');
  const scopes=[...new Set((q.scopes||[q.scope]).map(scopeKey))];
  if(!scopes.length || scopes.some(s=>JSON.parse(s).treeId && JSON.parse(s).treeId!==ctx.treeId && !ctx.migrating)) throw Error('Wrong tree or missing scope');
  for(const key of scopes) {
    const scope=JSON.parse(key);
    if(!ctx.migrating && ((scope.branch && scope.branch!==ctx.branch)||(scope.revision && scope.revision!==ctx.revision))) throw Error('Scope outside current worktree');
  }
  const attrs=normalize(db,q.attributes);
  const corrected=q.relation==='CORRECTS'?current(db,q.expectedVersion).find(a=>a.state==='ACTIVE' &&
    scopes.some(s=>within(JSON.parse(s),JSON.parse(a.scope)))):null;
  const validTo=date(q.validTo===undefined?corrected?.valid_to??null:q.validTo);
  const validFrom=date(q.validFrom===undefined?(corrected?corrected.valid_from:now()):q.validFrom);
  if(validFrom && validTo && validFrom>=validTo) throw Error('Invalid validity interval');
  const verified=evidence.some(e=>['observed','tested','verified','user'].includes(e.method) && (e.path||e.source));
  const state=verified && !['proposal','hypothesis','question'].includes(kind) && !ctx.deep && q.state!=='CANDIDATE' ? 'ACTIVE':'CANDIDATE';
  const replacing=['SUPERSEDES','CORRECTS'].includes(q.relation);
  const prior=q.expectedVersion?version(db,q.expectedVersion):null;
  if((q.expectedVersion&&!prior)||replacing&&(!prior||prior.subject!==subject||prior.kind!==kind||!q.reason||state!=='ACTIVE')) throw Error('VERSION_CONFLICT: invalid predecessor or insufficient evidence');
  const importKey=ctx.migrating?json([subject,kind,text,scopes[0]]):null;
  if(importKey) ctx.imports??=migrationPeers(db);
  const peers=importKey?[]:db.prepare(`SELECT v.*,a.scope,a.state,a.valid_from,a.valid_to FROM versions v INDEXED BY candidates CROSS JOIN applicability a INDEXED BY timeline ON v.id=a.version_id
    WHERE v.subject=? AND v.kind=? AND a.until IS NULL AND a.state=?`).all(subject,kind,state)
    .filter(p=>(ctx.migrating||local(JSON.parse(p.scope),ctx)) && scopes.some(s=>intersects(JSON.parse(s),JSON.parse(p.scope))) &&
      overlaps(p,{valid_from:validFrom,valid_to:validTo}));
  if(replacing && (!peers.some(p=>p.id===prior.id) || peers.some(p=>p.previous===prior.id && p.knowledge_id===prior.knowledge_id))) throw Error('VERSION_CONFLICT: stale predecessor');
  const values=a=>json(Object.entries(a).sort().map(([k,x])=>[k,x.normalized]));
  if(replacing && (prior.text===text && values(attrs)===values(JSON.parse(prior.attributes)))) throw Error('Self replacement');
  if(q.relation==='CONTRADICTS' && !peers.some(p=>p.id===prior?.id)) throw Error('Disjoint conflict');
  const match=importKey?ctx.imports.get(importKey):peers.find(p=>(!prior||p.id===prior.id) && scopes.length===1 && p.scope===scopes[0] &&
    values(attrs)===values(JSON.parse(p.attributes)) && (p.text===text || q.relation==='CONFIRMS' && Object.keys(attrs).length));
  if(match && q.relation==='CONTRADICTS') throw Error('Identical assertions do not conflict');
  if(match && (!q.relation || q.relation==='DUPLICATES' || q.relation==='CONFIRMS')) {
    if(q.relation==='CONFIRMS') {
      const previous=new Set(db.prepare('SELECT e.origin FROM support s JOIN evidence e ON e.id=s.evidence_id WHERE s.version_id=?').all(match.id).map(e=>e.origin));
      if(!evidence.some(e=>['observed','verified','tested','user'].includes(e.method)&&!previous.has(e.origin||e.source||e.path)))
        throw Error('Confirmation requires independent evidence');
    }
    attach(db,ctx,match,q.relation==='DUPLICATES'?evidence.map(e=>({...e,method:'duplicate'})):evidence,event);
    if(q.retention==='PERMANENT') {
      db.prepare("UPDATE knowledge SET retention='PERMANENT' WHERE id=?").run(match.knowledge_id);
      db.prepare('INSERT OR REPLACE INTO policy_history SELECT id,?,retention,pinned FROM knowledge WHERE id=?').run(event,match.knowledge_id);
    }
    assess(db,match.id,event,'Evidence received');
    return {id:match.id,knowledge_id:match.knowledge_id,state,relation:q.relation||'DUPLICATES'};
  }
  if(q.relation==='CONFIRMS'||q.relation==='DUPLICATES') throw Error('Evidence does not match');
  const knowledgeId=replacing?prior.knowledge_id:randomUUID(),id=randomUUID();
  if(!replacing) {
    if(q.retention==='TEMPORARY'&&!q.expires) throw Error('Expiry event required');
    db.prepare('INSERT INTO knowledge VALUES(?,?,?,?,0,?)').run(knowledgeId,subject,kind,q.retention||'PERSISTENT',q.expires||null);
  } else {
    if(q.retention==='PERMANENT') db.prepare("UPDATE knowledge SET retention='PERMANENT' WHERE id=?").run(knowledgeId);
    for(const s of scopes) {
      const covered=current(db,prior.id).filter(a=>a.state==='ACTIVE' && within(JSON.parse(s),JSON.parse(a.scope)));
      if(!covered.length) throw Error('VERSION_CONFLICT: incompatible scope');
      for(const a of covered) if(a.scope===s) {
        const correction=q.relation==='CORRECTS';
        if(!correction && (!validFrom || a.valid_from && validFrom<a.valid_from)) throw Error('Invalid supersession date');
        // A temporary exception hides the original only while it is valid.
        if(validTo && (!a.valid_to || validTo<a.valid_to)) continue;
        const end=validFrom===a.valid_from?null:validFrom;
        transition(db,a,event,{state:correction?'RETRACTED':'SUPERSEDED',reason:q.reason,valid_to:correction?a.valid_to:end});
      }
    }
  }
  db.prepare('INSERT OR REPLACE INTO policy_history SELECT id,?,retention,pinned FROM knowledge WHERE id=?').run(event,knowledgeId);
  db.prepare('INSERT INTO versions VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,knowledgeId,replacing?prior.id:null,subject,kind,text,q.rationale||q.reason||'',json(attrs),event,now());
  for(const [key,f] of Object.entries(attrs))
    db.prepare('INSERT INTO facts VALUES(?,?,?,?,?)').run(id,key,typeof f.value==='boolean'?Number(f.value):f.value,f.unit,typeof f.normalized==='boolean'?Number(f.normalized):f.normalized);
  for(const s of scopes) db.prepare('INSERT INTO applicability VALUES(?,?,?,?,?,?,NULL,?,?,0,?,NULL)').run(randomUUID(),id,s,validFrom,validTo,event,state,'[]','Published');
  const v=version(db,id);
  if(importKey) ctx.imports.set(importKey,{id,knowledge_id:knowledgeId});
  attach(db,ctx,v,evidence,event);
  assess(db,id,event,'Published');
  if(prior && q.relation && q.relation!=='INDEPENDENT')
    for(const s of scopes) link(db,id,prior.id,q.relation,s,q.reason,event);
  if(!q.relation && state==='ACTIVE') {
    for(const p of peers) {
      const old=JSON.parse(p.attributes);
      if(Object.keys(attrs).some(k=>old[k] && old[k].normalized!==attrs[k].normalized)) {
        const prev=JSON.parse(p.scope);
        for(const s of scopes.map(s=>JSON.parse(s))) if(intersects(prev,s)) {
          const intersection={...prev,...s};
          if(Object.keys(intersection).length>1) delete intersection.project;
          link(db,id,p.id,'CONTRADICTS',scopeKey(intersection),'Incompatible values',event);
        }
      }
    }
  }
  indexVersion(db,v);
  return {id,knowledge_id:knowledgeId,state};
}

export function changedSources(db,ctx) {
  const changes=[],files=new Map();
  for(const e of db.prepare('SELECT * FROM evidence WHERE tree_id=? AND path IS NOT NULL').iterate(ctx.treeId)){
    if(!files.has(e.path)){
      try { files.set(e.path,digest(readLocalFile(ctx.root,e.path))); }
      catch { files.set(e.path,null); }
    }
    const available=Number(files.get(e.path)===e.revision);
    if(available!==e.available) changes.push({id:e.id,available});
  }
  return changes;
}
function recheck(db,ctx,q,event) {
  const affected=new Set();
  for(const change of q.changes) {
    const e=db.prepare('SELECT * FROM evidence WHERE id=? AND tree_id=?').get(change.id,ctx.treeId);
    if(!e) throw Error('Unknown evidence');
    if(change.path && digest(readLocalFile(ctx.root,change.path))!==e.revision) throw Error('Rename content mismatch');
    db.prepare('UPDATE evidence SET available=?,path=? WHERE id=?').run(change.available,change.path||e.path,e.id);
    db.prepare('INSERT OR REPLACE INTO source_history SELECT id,?,path,available FROM evidence WHERE id=?').run(event,e.id);
    for(const row of db.prepare('SELECT version_id FROM support WHERE evidence_id=?').all(e.id)) affected.add(row.version_id);
  }
  const direct=new Set(affected);
  for(const id of affected) {
    assess(db,id,event,'Source change',direct.has(id)?[]:['NEEDS_REVIEW'],direct.has(id)?['NEEDS_REVIEW']:[]);
    if(affected.size>=1024) continue;
    for(const {src} of db.prepare("SELECT src FROM links WHERE dst=? AND type='DEPENDS_ON' LIMIT 128").all(id)) affected.add(src);
  }
  return {affected:affected.size,incomplete:affected.size>=1024};
}
export function change(db,ctx,q,event) {
  if(ctx.role==='planner' && !['ask','confirm'].includes(q.command)) throw Error('PLANNER_READ_ONLY');
  if(q.role || q.userApproved || q.host_verified || q.flags || q.USER_CONFIRMED) throw Error('Identity and flags cannot be supplied in task data');
  if(['state','ask','confirm','link'].includes(q.command) && !local(JSON.parse(scopeKey(q.scope)),ctx))
    throw Error('VERSION_CONFLICT: target outside scope');
  for(const id of [q.expectedVersion,q.src,q.dst,q.command==='ask'?q.id:null,q.winner].filter(Boolean)){
    const allowed=visibility(db,ctx,{history:true});
    if(!db.prepare('SELECT 1 FROM versions v WHERE v.id=? AND '+allowed.sql).get(id,...allowed.params))
      throw Error('VERSION_CONFLICT: target outside scope');
  }
  switch(q.command) {
  case 'batch':
    // Only the owner constructs a migration batch from the locked inventory.
    if(!Array.isArray(q.items)||!ctx.migrating&&(!q.items.length||q.items.length>5000)) throw Error('Invalid batch');
    return {items:q.items.map(item=>{
      if(!['publish','attribute','link'].includes(item.command)) throw Error('Invalid batch command');
      return change(db,ctx,item,event);
    })};
  case 'publish': return publish(db,ctx,q,event);
  case 'attribute': {
    const result=register(db,q,event);
    const rows=db.prepare('SELECT v.* FROM versions v JOIN facts f ON f.version_id=v.id WHERE f.attribute_id=?').all(result.id);
    for(const row of rows) indexVersion(db,row);
    return ctx.reviewing ? {id:result.id} : result;
  }
  case 'source': {
    const changes=db.prepare('SELECT id FROM evidence WHERE source=? AND tree_id=?').all(q.source,ctx.treeId);
    if(!changes.length) throw Error('Unknown evidence');
    return recheck(db,ctx,{changes:changes.map(e=>({...e,path:q.path,available:q.path?1:0}))},event);
  }
  case 'refresh':
    return recheck(db,ctx,{changes:changedSources(db,ctx)},event);
  case 'link': {
    if(['SUPERSEDES','CORRECTS'].includes(q.type)) throw Error('Replacement requires a new full version');
    if(q.type==='CONTRADICTS' && !current(db,q.src).some(a=>current(db,q.dst).some(b=>intersects(JSON.parse(a.scope),JSON.parse(b.scope)))))
      throw Error('Disjoint scope');
    link(db,q.src,q.dst,q.type,scopeKey(q.scope),q.reason,event);
    return {linked:true};
  }
  case 'resolve': {
    const d=db.prepare('SELECT * FROM disputes WHERE id=? AND closed IS NULL').get(q.id);
    if(!d||!q.reason||![d.src,d.dst].includes(q.winner)||!q.evidence?.length) throw Error('Resolution requires evidence and a winning version');
    if(!local(JSON.parse(d.scope),ctx)) throw Error('VERSION_CONFLICT: dispute outside scope');
    if(!q.evidence.some(e=>['observed','verified','tested'].includes(e.method))) throw Error('Verified evidence required');
    const losing=q.winner===d.src?d.dst:d.src;
    const allowed=visibility(db,ctx,{history:true});
    if(!db.prepare('SELECT 1 FROM versions v WHERE v.id=? AND '+allowed.sql).get(losing,...allowed.params))
      throw Error('VERSION_CONFLICT: target outside scope');
    const target=db.prepare('SELECT k.* FROM knowledge k JOIN versions v ON k.id=v.knowledge_id WHERE v.id=?').get(losing);
    if((target.pinned || target.retention==='PERMANENT')&&!ctx.userApproved) throw Error('Protected decision');
    if(!current(db,losing).some(a=>a.scope===d.scope && a.state==='ACTIVE') ||
       !current(db,q.winner).some(a=>a.scope===d.scope && a.state==='ACTIVE')) throw Error('Resolve overlapping scopes separately');
    attach(db,ctx,version(db,q.winner),q.evidence,event);
    db.prepare('UPDATE disputes SET closed=?,resolution=? WHERE id=?').run(event,q.reason,d.id);
    for(const id of [d.src,d.dst]) {
      if(id!==q.winner) for(const a of current(db,id)) if(a.scope===d.scope) transition(db,a,event,{state:'RETRACTED',reason:q.reason});
      if(!db.prepare('SELECT 1 FROM disputes WHERE (src=? OR dst=?) AND closed IS NULL').get(id,id))
        assess(db,id,event,q.reason,[],['DISPUTED']);
    }
    return {closed:true};
  }
  case 'ask': {
    const v=version(db,q.id),scope=scopeKey(q.scope);
    if(!v || !['requirement','proposal'].includes(v.kind)||!q.question?.trim() || !current(db,q.id).some(a=>a.scope===scope && ['CANDIDATE','ACTIVE'].includes(a.state))) throw Error('Invalid clarification target');
    db.prepare('INSERT OR IGNORE INTO questions VALUES(?,?,?,?,?,NULL,NULL)').run(randomUUID(),q.id,scope,q.question,event);
    return db.prepare('SELECT id,asked,replied FROM questions WHERE version_id=? AND scope=?').get(q.id,scope);
  }
  case 'confirm': {
    if(!ctx.userApproved||ctx.role!=='planner'||!q.replyRef?.trim()) throw Error('Explicit Planner answer required');
    const ask=db.prepare('SELECT * FROM questions WHERE id=? AND replied IS NULL').get(q.questionId);
    if(!ask||ask.version_id!==q.expectedVersion||ask.scope!==scopeKey(q.scope)) throw Error('VERSION_CONFLICT: question expired');
    const v=version(db,ask.version_id);
    const a=current(db,v.id).find(x=>x.scope===ask.scope && ['CANDIDATE','ACTIVE'].includes(x.state));
    if(!a || db.prepare("SELECT 1 FROM links WHERE dst=? AND type IN ('SUPERSEDES','CORRECTS')").get(v.id)) throw Error('Stale question');
    if(v.kind==='requirement' && q.requirement && q.requirement!==v.text) throw Error('Requirement text mismatch');
    const e={source:q.replyRef,type:'conversation',method:'user'};
    let target=v;
    if(v.kind==='proposal') {
      const result=publish(db,ctx,{subject:v.subject,text:q.requirement||v.text,kind:'requirement',scope:q.scope,
        attributes:JSON.parse(v.attributes),evidence:[e],retention:'PERMANENT'},event);
      target=version(db,result.id);
      link(db,target.id,v.id,'RELATED_TO',a.scope,'Clarified proposal',event);
    } else {
      attach(db,ctx,v,[e],event);
      transition(db,a,event,{state:'ACTIVE'});
    }
    db.prepare('UPDATE questions SET reply_ref=?,replied=? WHERE id=?').run(q.replyRef,event,ask.id);
    for(const row of current(db,target.id)) if(row.scope===ask.scope)
      transition(db,row,event,{flags:json([...new Set([...JSON.parse(row.flags),'USER_CONFIRMED'])])});
    assess(db,target.id,event,'Explicit Planner answer',[],['NEEDS_REVIEW']);
    return {id:target.id,knowledge_id:target.knowledge_id,replyRef:q.replyRef};
  }
  case 'protect': {
    if(!ctx.userApproved||typeof q.pin!=='boolean') throw Error('Explicit user decision required');
    assertKnowledgeScope(db,ctx,q.knowledgeId);
    if(!db.prepare('UPDATE knowledge SET pinned=?,retention=? WHERE id=?').run(+q.pin,q.pin?'PERMANENT':'PERSISTENT',q.knowledgeId).changes) throw Error('Unknown knowledge');
    db.prepare('INSERT INTO policy_history SELECT id,?,retention,pinned FROM knowledge WHERE id=?').run(event,q.knowledgeId);
    return {pinned:q.pin};
  }
  case 'state': {
    const a=current(db,q.expectedVersion).find(x=>x.scope===scopeKey(q.scope));
    const k=db.prepare('SELECT k.* FROM knowledge k JOIN versions v ON k.id=v.knowledge_id WHERE v.id=?').get(q.expectedVersion);
    const allowed={ACTIVE:['ARCHIVED','RETRACTED'],CANDIDATE:['ACTIVE','ARCHIVED','RETRACTED'],ARCHIVED:['CANDIDATE']};
    if(!a || !q.reason || !allowed[a.state]?.includes(q.state) || (k.retention==='PERMANENT'&&!ctx.userApproved)) throw Error('Forbidden transition');
    if(q.state==='ACTIVE') {
      if(!q.evidence?.some(e=>['tested','verified','observed'].includes(e.method))) throw Error('Verification required');
      attach(db,ctx,version(db,q.expectedVersion),q.evidence,event);
    }
    transition(db,a,event,{prior:a.state,state:q.state,reason:q.reason});
    assess(db,q.expectedVersion,event,q.reason,[],q.state==='ACTIVE'?['NEEDS_REVIEW']:[]);
    return {state:q.state};
  }
  default: throw Error('Unknown knowledge operation');
  }
}
