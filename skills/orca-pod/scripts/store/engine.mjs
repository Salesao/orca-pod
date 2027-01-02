import fs from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {digest,probe,checkPath,reviewHash} from './project.mjs';
import {change,changedSources,visibility} from './knowledge.mjs';
import {atRegistryCut,candidates} from './attributes.mjs';
import {syncWiki} from './wiki.mjs';
import {profiles,initializeSearch,verifySearch,rebuildSearch,indexVersion} from './search.mjs';
import {initializeUtility,recordUtility} from './utility.mjs';
import {search,closeSearch,invalidateSearch,reindex,updateGraph} from './search.mjs';
import {afterCommit,beforeCommit,guard,initializeRecovery,recoveryStatus,ensureReadable,recovery,blocked,backup} from './recovery.mjs';
import {load} from './recovery-files.mjs';
import {readLocalFile} from '../memory-files.mjs';
import {validateRecord} from '../memory-format.mjs';

const reads=['search','context','topics','recent','links','show'];
const reviewers=['reviewer','chief','chief-reviewer'];
const json=JSON.stringify;
const meta=db=>db.prepare('SELECT * FROM meta').get();
function open(ctx,create) {
  for(const suffix of ['','-wal','-shm','-journal']) checkPath(ctx.dbPath+suffix);
  if(!create&&!fs.existsSync(ctx.dbPath)) throw Error('RECOVERY_REQUIRED');
  const db=new DatabaseSync(ctx.dbPath);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2500; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=512; PRAGMA journal_size_limit=8388608');
    if(create) {
      db.exec('BEGIN IMMEDIATE');
      db.exec(fs.readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));
      db.prepare('INSERT INTO meta VALUES(?,1,0,1)').run(ctx.projectId);
      initializeSearch(db);
      db.exec('COMMIT');
    }
    if(db.prepare('PRAGMA user_version').get().user_version!==1 || meta(db).schema_version!==1 || meta(db).project_id!==ctx.projectId) throw Error('Unsupported or foreign memory schema');
    if(db.prepare('PRAGMA journal_mode=WAL').get().journal_mode!=='wal') throw Error('WAL unavailable');
    if(!create) initializeUtility(db);
    return db;
  } catch(e) { db.close(); throw e; }
}
function projectSettings(db) {
  const base=db.prepare("SELECT setting,profiles FROM settings WHERE tree_id='*'").get();
  return base
    ? {setting:JSON.parse(base.setting),profiles:profiles(JSON.parse(base.profiles))}
    : {setting:{mode:'basic'},profiles:profiles()};
}
function configure(db,ctx,q){
  const current=q.projectDefault ? projectSettings(db) : ctx;
  const setting=q.setting||current.setting;
  if(q.expectedBinding!==undefined && q.expectedBinding!==ctx.binding) throw Error('Project changed. Reopen setup.');
  if(q.onlyIfUnconfigured && db.prepare('SELECT 1 FROM settings WHERE tree_id=?').get(ctx.treeId))
    throw Error('Worktree already configured. Refresh status.');
  if(q.expectedProfiles && json(profiles(q.expectedProfiles))!==json(current.profiles)) throw Error('Profiles changed. Reopen setup.');
  if(q.expectedSetting && json(q.expectedSetting)!==json(current.setting)) throw Error('Setting changed. Reopen setup.');
  if(!['basic','local'].includes(setting.mode) || setting.mode==='local' && setting.id!=='e5-small') throw Error('Unsupported mode');
  const tree=q.projectDefault?'*':ctx.treeId;
  const limits=profiles(q.profiles||current.profiles);
  const stmt=db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?,?)');
  stmt.run(tree,json(setting),json(limits));
  db.prepare('INSERT OR IGNORE INTO settings VALUES(?,?,?)').run('*',json(setting),json(limits));
  return {setting,profiles:limits};
}
function stage(db,ctx,q,event) {
  const record=q.record;
  const existingRecords=db.prepare('SELECT payload FROM tasks WHERE tree_id=?').all(ctx.treeId).map(t=>JSON.parse(t.payload));
  const {errors}=validateRecord(record,{root:ctx.root,existingRecords});
  if(errors.length) throw Error(errors[0].message);
  if(record.mode==='pipeline' && !['coordinator','implementer'].includes(ctx.role)) throw Error('Only the stage owner can submit a pipeline result');
  if(record.pipeline && record.outcome==='completed'){
    const {report,verdict}=record.pipeline;
    const source=readLocalFile(ctx.root,report).toString('utf8');
    if(!source.split(/\r?\n/).some(line=>line.trim()===verdict || line.trim()==='Verdict: '+verdict)) throw Error('Verdict absent from supplied report');
  }
  const id=ctx.treeId+'-'+record.taskId;
  db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,?,?)').run(id,event,ctx.treeId,ctx.revision,ctx.agent,ctx.role,json(record));
  for(const vid of q.versions||[]) db.prepare('INSERT INTO task_versions VALUES(?,?)').run(id,vid);
  return {id,outcome:record.outcome,verification:record.verification};
}
// Read-only roles must be able to withhold changed evidence without
// refreshing live knowledge. Capture dependencies at the same cut.
function staleSources(db,ctx,changes) {
  const unavailable=changes.filter(x=>!x.available).map(x=>x.id);
  if(!unavailable.length) return;
  const limit=ctx.profiles.customResources.scan;
  const affected=db.prepare(`WITH RECURSIVE blocked(id) AS (
    SELECT version_id FROM support WHERE evidence_id IN (SELECT value FROM json_each(?))
    UNION SELECT l.src FROM links l JOIN blocked b ON b.id=l.dst WHERE l.type='DEPENDS_ON'
  ) SELECT id FROM blocked LIMIT ?`).all(json(unavailable),limit+1);
  if(affected.length>limit) throw Error('Stale dependencies exceed scan limit');
  return {unavailable,stale:affected.map(x=>x.id)};
}
function withholdSources(ctx,sources) {
  if(!sources) return;
  ctx.unavailable=new Set(sources.unavailable);
  ctx.stale=new Set(sources.stale);
}
function apply(db,ctx,q,event) {
  switch(q.command){
  case 'init': case 'configure': return configure(db,ctx,q);
  case 'task': case 'record': return stage(db,ctx,q,event);
  case 'utility': return recordUtility(db,ctx,q,event);
  case 'review': {
    // All reviewers of a task and input share the first cut, including agents
    // who attach after a peer has already published a finding.
    const group=digest(json([ctx.treeId,ctx.task,ctx.revision,q.round||1,q.report,q.graph]));
    const shared=db.prepare('SELECT r.*,g.code_hash FROM review_groups g JOIN reviews r ON g.review_id=r.id WHERE g.id=?').get(group);
    if(shared){
      const {files,hash}=JSON.parse(shared.code_hash);
      if(hash!==ctx.reviewCode.hash || json(files)!==json(ctx.reviewCode.files)) throw Error('Review input changed; open a new round');
      return {reviewId:shared.id,snapshot:shared.snapshot,revision:shared.revision};
    }
    const id=randomUUID();
    db.prepare('INSERT INTO reviews VALUES(?,?,?,?,?,?)').run(id,ctx.treeId,ctx.revision,event-1,q.report||null,q.graph||null);
    const sources=staleSources(db,ctx,changedSources(db,ctx));
    db.prepare('INSERT INTO review_groups VALUES(?,?,?)').run(group,id,json({...ctx.reviewCode,sources}));
    return {reviewId:id,snapshot:event-1,revision:ctx.revision};
  }
  case 'maintenance': {
    const {cursor,summary}=q;
    db.prepare('INSERT OR REPLACE INTO maintenance VALUES(?,?,?,?,?)').run(q.runId,q.profile,cursor,event,json(summary));
    return {cursor,summary,runId:q.runId,resume:cursor!==null?q.runId:null,inputHash:q.inputHash};
  }
  default: return change(db,ctx,q,event);
  }
}
function transact(db,ctx,q,options={}) {
  if(typeof q.operationId!=='string'||!q.operationId.trim()||q.operationId.length>240) throw Error('operationId required');
  if(ctx.generation!==meta(db).generation || q.generation!==undefined&&q.generation!==ctx.generation) throw Error('STALE_GENERATION');
  const hash=digest(json([ctx.treeId,ctx.role,ctx.agent,...(q.command==='utility'?[ctx.session,ctx.task]:[]),q]));
  blocked(db,ctx,q);
  const row=db.prepare('SELECT * FROM operations WHERE id=?').get(q.operationId);
  if(row) {
    if(row.generation!==ctx.generation) throw Error('STALE_GENERATION');
    if(row.hash!==hash) throw Error('OPERATION_CONFLICT');
    initializeRecovery(db,ctx); return {...JSON.parse(row.result),replayed:true};
  }
  const log=beforeCommit(db,ctx);
  let result;
  try {
    db.exec('BEGIN IMMEDIATE');
    const {event}=db.prepare('UPDATE meta SET event=event+1 RETURNING event').get();
    result={...apply(db,ctx,q,event),event,generation:ctx.generation};
    db.prepare('INSERT INTO operations VALUES(?,?,?,?,?,?,?,?,?)').run(q.operationId,ctx.generation,event,hash,ctx.agent,ctx.role,ctx.session,ctx.task,json(result));
    options.beforeCommit?.(db,result);
    ctx.fault?.('before-commit');
    db.exec('COMMIT');
  } catch(e) {
    if(db.isTransaction) db.exec('ROLLBACK');
    log.close(); throw e;
  }
  ctx.fault?.('after-commit');
  const ack=afterCommit(db,ctx,q,result,log);
  return {...result,...ack};
}
export function openEngine(project) {
  const create=project.status==='initializing';
  let db,failed,opened;
  try {
    opened=guard(project,{create});
    db=open(project,opened.created);
    initializeRecovery(db,project);
    project.finish();
  } catch(e) { if(db?.isOpen) db.close(); failed=e; }
  let exclusive=false;
  async function dispatch(ctx,q) {
    if(q.command==='close'){await closeSearch(ctx);return {closed:true};}
    if(q.command==='reconstruct'){
      if(!failed || (checkPath(ctx.dbPath) && !/DELETION_REGISTRY_UNVERIFIED|RECOVERY_GAP|DATABASE_CORRUPT|RECOVERY_REQUIRED/.test(failed.message)))
        throw Error('RECONSTRUCTION_REQUIRES_LOSS');
      if(ctx.role!=='standalone') throw Error('Standalone user action required');
      return recovery(null,ctx,q);
    }
    if(failed && q.command==='restore') {
      const {restoreOffline}=await import('./recovery.mjs');
      const outcome=restoreOffline(ctx,q);
      if(outcome.restored){
        db=open(project,false); initializeRecovery(db,project);
        opened={recovered:true}; failed=null;
      }
      return outcome;
    }
    if(failed) throw failed;
    if(exclusive) throw Error('SERVICE_BUSY');
    const {generation,event}=meta(db);
    const stored=db.prepare("SELECT * FROM settings WHERE tree_id IN (?, '*') ORDER BY tree_id='*' LIMIT 1").get(ctx.treeId);
    const setting=stored?JSON.parse(stored.setting):{mode:'basic'};
    const limits=profiles(stored?JSON.parse(stored.profiles):{});
    Object.assign(ctx,{generation,setting,mode:setting.mode,profiles:limits,
      check(){if(meta(db).generation!==generation) throw Error('STALE_GENERATION');ensureReadable(db,ctx);},
      reopen(){db=open(ctx,false);return db;}});
    if(q.command!=='status' && q.command!=='restore' &&
       [q.generation,ctx.leaseGeneration,ctx.clientGeneration].some(n=>n!==undefined && n!==generation))
      throw Error('STALE_GENERATION: refresh status before retrying');
    const writer=(input,options)=>transact(db,ctx,input,options);
    const legacy=ctx.legacy && (!checkPath(join(ctx.dir,'migration.json')) ||
      !load(join(ctx.dir,'migration.json')).done?.includes(ctx.treeId));
    if(q.command==='status') {
      const r=recoveryStatus(db,ctx);
      const projectDefault=projectSettings(db);
      const worktreeOverride=stored?.tree_id===ctx.treeId ? {setting,profiles:limits} : null;
      const result={...probe(),projectDefault,worktreeOverride,schemaVersion:1,projectId:ctx.projectId,treeId:ctx.treeId,revision:ctx.revision,branch:ctx.branch,
        generation,event,setting,profiles:limits,selection:setting.mode,wiki:join(ctx.dir,'wiki'),pid:process.pid,
        sources:db.prepare('SELECT count(*) n FROM versions').get().n,vectors:db.prepare('SELECT count(*) n FROM search_vectors').get().n,
        chunks:db.prepare('SELECT count(*) n FROM search_chunks').get().n,...r,recovered:opened.recovered};
      const migrationRequired=legacy||!!r.migration&&!['switched','complete'].includes(r.migration);
      return {status:r.cleanup!=='CLEAN'?r.cleanup:migrationRequired?'MIGRATION_REQUIRED':'CURRENT',result,migrationRequired};
    }
    const reviewing=ctx.reviewing=reviewers.includes(ctx.role)||!!q.reviewId;
    if(ctx.role==='planner' && ![...reads,'ask','confirm','question','candidates'].includes(q.command)) throw Error('PLANNER_READ_ONLY');
    if(reviewing && ![...reads,'review','publish','attribute','link','batch','ask','candidates'].includes(q.command)) throw Error('REVIEW_SNAPSHOT_ONLY');
    if(q.command==='migrate'){
      if(!q.apply) throw Error('Use read-only preview');
      exclusive=true;ctx.migrating=true;
      try {const {migration}=await import('./migrate.mjs');return await migration(db,ctx,q,writer);}
      finally {exclusive=false;}
    }
    if(legacy && !['cleanup','verify','restore'].includes(q.command)) throw Error('MIGRATION_REQUIRED: unregistered legacy worktree');
    if(!['cleanup','erase'].includes(q.command)) ensureReadable(db,ctx);
    if(ctx.changesOnly && ['question','candidates','tasks'].includes(q.command)) throw Error('Outside changes-only review');
    if(['backup','verify','restore','erase','cleanup'].includes(q.command)) {
      if(q.command==='backup') syncWiki(db,ctx);
      return recovery(db,ctx,q);
    }
    if(q.command==='review' && !reviewing) throw Error('Review role required');
    if(q.command==='review') {
      const files=q.files||[];
      if(!Array.isArray(files)||files.length>512) throw Error('Invalid review file list');
      ctx.reviewCode={files,hash:reviewHash(ctx,files)};
    }
    if(reviewing && (reads.includes(q.command)||q.command==='candidates') && !q.reviewId) throw Error('Frozen reviewId required');
    if(q.reviewId && q.command!=='review') {
      const row=db.prepare('SELECT r.*,g.code_hash FROM reviews r JOIN review_groups g ON r.id=g.review_id WHERE r.id=? AND tree_id=?').get(q.reviewId,ctx.treeId);
      if(!row || row.revision!==ctx.revision) throw Error('Stale review input');
      const code=JSON.parse(row.code_hash);
      if(reviewHash(ctx,code.files)!==code.hash) throw Error('Stale review input');
      ctx.snapshot=row.snapshot;
      withholdSources(ctx,code.sources);
    }
    if(reads.includes(q.command)){
      if(ctx.snapshot==null) {
        const changes=changedSources(db,ctx);
        if(ctx.role==='planner') withholdSources(ctx,staleSources(db,ctx,changes));
        else if(changes.length) writer({command:'refresh',operationId:randomUUID()});
      }
      const data=await search(db,ctx,q);
      ctx.check();
      return {status:'CURRENT',generation,...data};
    }
    if(q.command==='tasks') {
      if(ctx.changesOnly||reviewing) throw Error('Task history outside review input');
      const rows=db.prepare('SELECT id,event,revision,actor,role,payload FROM tasks WHERE tree_id=? AND event<=? ORDER BY event DESC LIMIT 20').all(ctx.treeId,ctx.snapshot??event);
      let left=limits.customContext.tokens;
      const result=[];
      for(const row of rows) {
        const {title,summary,verification,outcome,taskId,pipeline}=JSON.parse(row.payload);
        const versions=db.prepare('SELECT version_id FROM task_versions WHERE task_id=?').all(row.id);
        const card={taskId,title,summary,verification,outcome,versions,revision:row.revision,pipeline};
        if((left-=Buffer.byteLength(json(card)))<0) break;
        result.push(card);
      }
      return {result,incomplete:left<0};
    }
    if(q.command==='question') {
      const view=visibility(db,ctx,{candidates:true});
      const ask=db.prepare('SELECT q.question,q.scope,q.version_id,v.subject,v.text,v.kind FROM questions q JOIN versions v ON v.id=q.version_id WHERE q.id=? AND replied IS NULL AND '+view.sql).get(q.questionId,...view.params);
      if(!ask) throw Error('Missing open question');
      return ask;
    }
    if(q.command==='candidates') return {result:atRegistryCut(db,ctx,()=>candidates(db,q))};
    if(q.command==='lint') {
      const ok=db.prepare('PRAGMA quick_check').get().quick_check==='ok'&&!db.prepare('PRAGMA foreign_key_check').get();
      if(!ok) throw Error('Integrity check failed');
      verifySearch(db); return {ok};
    }
    if(q.command==='wiki') return syncWiki(db,ctx);
    if(q.command==='sync') {
      const wiki=syncWiki(db,ctx);
      if(q.rebuild) rebuildSearch(db);
      if(q.dropVectors) db.exec('DELETE FROM search_vectors');
      if(q.dropVectors||q.rebuild) invalidateSearch(db);
      const diagnostics=await reindex(db,ctx,{...q,all:true});
      const graph=q.indexOnly?'not-requested':await updateGraph(ctx,q);
      return {wiki,diagnostics,graph,index:'updated'};
    }
    if(q.command==='maintenance'){
      if(q.apply && q.operationId){
        const prior=db.prepare('SELECT generation,result FROM operations WHERE id=?').get(q.operationId);
        if(prior) {
          const saved=JSON.parse(prior.result);
          if(prior.generation!==generation) throw Error('STALE_GENERATION');
          if(saved.inputHash!==digest(json([ctx.treeId,ctx.role,ctx.agent,q]))) throw Error('OPERATION_CONFLICT');
          return {...saved,replayed:true};
        }
      }
      if(q.apply && !q.operationId) throw Error('operationId required');
      const {maintain}=await import('./maintenance.mjs');
      exclusive=true;
      try { return await maintain(db,ctx,q,writer); }
      finally {exclusive=false;}
    }
    if(q.command==='init'&&!q.operationId) q.operationId=randomUUID();
    const result=writer(q);
    const ids=(result.items||[result]).map(x=>x.knowledge_id).filter(Boolean);
    if(!reviewing && ids.length && ids.length<=100) {
      try { result.wiki=syncWiki(db,ctx,ids); }
      catch { result.wiki={pending:true,reason:'Retry Wiki sync'}; }
    }
    return result;
  }
  return {dispatch,async close(){await closeSearch(); if(db?.isOpen){db.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close();}}};
}
