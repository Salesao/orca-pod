// Service owner only. Never open a missing registered DB in create mode.
import fs from 'node:fs';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomic,digest,home } from './project.mjs';
import { localPath } from '../memory-files.mjs';
import { invalidateSearch, rebuildSearch } from './search.mjs';
import { check, opaque, paths, mkdir, stat, fileHash, read, write, flush, save, load, witness, update,
  initializeRegistry, walk, staleExport } from './recovery-files.mjs';
import { meta, inspect, underDatabase, checkpoint, beginLog, finishLog, replay,
  bundles, bundlePath, verifyBundle, backup, testLegacy } from './recovery-snapshots.mjs';
import { erase, cleanup } from './recovery-erase.mjs';

export { blocked } from './recovery-erase.mjs';
export { beginLog as beforeCommit, backup };

function receipt(ctx,op) {
  return join(mkdir(join(ctx.dir,'restore-receipts')),opaque(op)+'.json');
}
function switching(ctx) { return join(ctx.dir,'switch.json'); }
function finishSwitch(ctx,registry) {
  const marker = switching(ctx);
  if (!stat(marker,false,true)) return false;
  const state = load(marker), {db,backups} = paths(ctx);
  check(state.projectId===ctx.projectId && state.deletionRevision===registry.revision && !registry.pending,
    'STALE_RECOVERY');
  const prepared = join(ctx.dir,'restore-'+opaque(state.id)+'.sqlite');
  const prior = mkdir(join(backups,'.switch-'+state.id));
  if (stat(prepared,false,true)) {
    check(fileHash(prepared)===state.hash,'INVALID_RECOVERY_IMAGE');
    for (const suffix of ['-shm','-wal','-journal','']) {
      const file = db+suffix;
      if (stat(file,false,true)) {
        const to = join(prior,'memory.sqlite'+suffix);
        check(!stat(to,false,true),'SWITCH_COLLISION');
        fs.renameSync(file,to);
      }
    }
    flush(prior); flush(ctx.dir);
    ctx.fault?.('before-database-switch');
    fs.renameSync(prepared,db); flush(ctx.dir);
    ctx.fault?.('after-database-switch');
  }
  underDatabase(db,copy=>{
    const row = inspect(copy,ctx,registry);
    check(row.generation===state.generation && row.event===state.event,'WRONG_RECOVERY_POINT');
    const ack = witness(ctx,'ack');
    if (ack.generation!==row.generation) checkpoint(copy,ctx,ack,registry);
  });
  // Only release the old database once the replacement and its independent
  // recovery point verify. Never delete an unverified partial restoration.
  if (!state.partial) fs.rmSync(prior,{recursive:true});
  if (state.backupId) restoreWiki(ctx,state.backupId);
  if (state.op) save(receipt(ctx,state.op),{op:state.op,id:state.backupId,partial:state.partial,result:state.result});
  fs.unlinkSync(marker); flush(ctx.dir);
  return true;
}
function restoreWiki(ctx,id) {
  if (!id) return;
  const from = join(bundlePath(ctx,id),'wiki'), {wiki} = paths(ctx);
  if (!stat(from,true,true)) return;
  mkdir(wiki);
  for (const name of walk(from)) {
    const input = join(from,name), dest = join(wiki,name);
    mkdir(dirname(dest));
    const data=read(input), hash=digest(data);
    for (const candidate of [dest,dest+'.recovered-'+id,dest+'.recovered-'+id+'-'+randomUUID()]) {
      if(!stat(candidate,false,true)) {
        try { atomic(candidate,data,true); break; }
        catch(e) { if(e.code!=='EEXIST') throw e; }
      }
      if(fileHash(candidate)===hash) break;
      if(candidate.startsWith(dest+'.recovered-'+id+'-')) throw Error('CONCURRENT_WIKI_RESTORE');
    }
  }
}
function restore(ctx,registry,ack,{id,partial=false,op}={}) {
  check(!registry.pending && registry.revision===ack.deletionRevision,'DELETION_BARRIER');
  const marker = switching(ctx), nonce = randomUUID();
  const target = join(ctx.dir,'restore-'+nonce+'.sqlite');
  let chosen = null;
  try {
    if (id) {
      chosen = verifyBundle(ctx,id,registry);
      check(!chosen.legacy,'LEGACY_SOURCE_ONLY: use the isolated migration audit');
      check(chosen.generation<=ack.generation && chosen.event<=ack.event,'FOREIGN_RECOVERY_POINT');
    }
    const exact = chosen && chosen.generation===ack.generation && chosen.event===ack.event;
    if (exact || partial) {
      check(chosen,'BACKUP_REQUIRED');
      fs.copyFileSync(join(bundlePath(ctx,id),'memory.sqlite'),target,fs.constants.COPYFILE_EXCL);
    } else replay(ctx,ack,registry,target);
    const row = underDatabase(target,db=>{
      const before = inspect(db,ctx,registry);
      check(partial || before.event===ack.event,'RECOVERY_GAP');
      db.prepare('UPDATE meta SET generation=?').run(ack.generation+1);
      if (!exact || chosen.type==='Lightweight') rebuildSearch(db);
      db.exec('PRAGMA journal_mode=DELETE; VACUUM');
      return inspect(db,ctx,registry);
    });
    check(witness(ctx,'deletions').serial===registry.serial && witness(ctx,'ack').serial===ack.serial,
      'RECOVERY_POINT_CHANGED');
    if (id) verifyBundle(ctx,id,registry);
    const result={restored:true,generation:row.generation,event:row.event,lost:ack.event-row.event,
      from:partial || exact ? id : 'acknowledged-journal',partial};
    save(marker,{projectId:ctx.projectId,id:nonce,deletionRevision:registry.revision,
      generation:row.generation,event:row.event,hash:fileHash(target),partial,op,backupId:id,result});
    finishSwitch(ctx,registry);
    return result;
  } finally { if (!stat(marker,false,true)) fs.rmSync(target,{force:true}); }
}
export function guard(ctx,{create=false}={}) {
  const {db,registry,backups,tail,migration} = paths(ctx);
  if (create && !stat(db,false,true)) {
    initializeRegistry(ctx);
    check(!witness(ctx,'ack',true),'EXISTING_ACK_REQUIRES_RECOVERY');
    if (ctx.legacy && !stat(migration,false,true)) save(migration,{phase:'requested',projectId:ctx.projectId});
    return {created:true,recovered:false};
  }
  for (const dir of [registry,backups,tail]) stat(dir,true);
  const barrier = witness(ctx,'deletions');
  const switched = finishSwitch(ctx,barrier);
  const ack = witness(ctx,'ack',create);
  let usable = !!stat(db,false,true)?.size;
  if (usable) {
    try {
      const row = underDatabase(db,copy=>inspect(copy,ctx,barrier.pending ? {entries:[]} : barrier),true);
      check(!ack || row.generation===ack.generation,'GENERATION_MISMATCH');
      if (ack && row.event<ack.event) usable=false;
    } catch (e) {
      if (e.code!=='DATABASE_CORRUPT' && ![11,26].includes(e.errcode)) throw e;
      usable=false;
    }
  }
  if (usable) return {created:false,recovered:switched};
  check(ack && !barrier.pending,'RECOVERY_REQUIRED');
  try { return {...restore(ctx,barrier,ack),created:false,recovered:true}; }
  catch (error) {
    if (stat(switching(ctx),false,true)) throw error;
    for (const id of bundles(ctx)) {
      let m;
      try { m=verifyBundle(ctx,id,barrier); } catch { continue; }
      if (!m.legacy && m.generation===ack.generation && m.event===ack.event)
        return {...restore(ctx,barrier,ack,{id}),created:false,recovered:true};
    }
    throw error;
  }
}
export function initializeRecovery(db,ctx) {
  const registry = witness(ctx,'deletions');
  if (registry.pending) return cleanup(db,ctx);
  const ack = witness(ctx,'ack',ctx.status==='initializing' || ctx.create===true);
  const row = meta(db);
  check(!ack || (row.generation===ack.generation && row.event>=ack.event &&
    registry.revision===ack.deletionRevision),'RECOVERY_REQUIRED');
  if (!ack || ack.event<row.event) checkpoint(db,ctx,ack,registry);
}
export function ensureReadable(db,ctx) {
  const {migration} = paths(ctx);
  if (stat(migration,false,true)) {
    const stage = load(migration);
    check(['switched','complete'].includes(stage.phase),'MIGRATION_REQUIRED: resume manual migration');
  }
  const registry = witness(ctx,'deletions');
  check(!registry.pending,'CLEANUP_INCOMPLETE');
  check(!staleExport(ctx,registry),'RETIRED_WIKI_EXPORT');
  if (ctx.deletionRevision===undefined) ctx.deletionRevision=registry.revision;
  check(ctx.deletionRevision===registry.revision,'STALE_DELETION_REVISION');
  check(!stat(switching(ctx),false,true),'RECOVERY_IN_PROGRESS');
}
export function afterCommit(db,ctx,q,result,log) {
  const ack = finishLog(db,ctx,log);
  const note = {acknowledged:ack.event};
  // The recovery log already protects a scan cursor. Snapshot changed
  // knowledge and pending Wiki edits, not a full copy per read-only page.
  if (['task','record','confirm','protect','wiki'].includes(q.command) ||
      q.command==='maintenance' && q.summary.changed || q.retention==='PERMANENT') {
    try { note.backup = backup(db,ctx,'Lightweight'); }
    catch (e) { note.backup = {verified:false,reason:e.code ?? 'BACKUP_FAILED'}; }
  }
  return note;
}
export function recoveryStatus(db,ctx) {
  const registry = witness(ctx,'deletions'), ack = witness(ctx,'ack');
  const snapshots = bundles(ctx).map(id=>{
    try {
      const {created,event,type,generation,deletionRevision,legacy} = load(join(bundlePath(ctx,id),'manifest.json'));
      return {id,created,event,type,generation,deletionRevision,legacy};
    } catch { return {id,invalid:true}; }
  }).sort((a,b)=>(b.created??'').localeCompare(a.created??''));
  const {migration} = paths(ctx);
  return {deletionRevision:registry.revision,cleanup:registry.pending || staleExport(ctx,registry) ? 'CLEANUP_INCOMPLETE':'CLEAN',
    acknowledged:ack.event,generation:ack.generation,lastBackup:snapshots[0]??null,backups:snapshots,
    migration:stat(migration,false,true) ? load(migration).phase : null};
}

function candidate(ctx,{path,kind='file',start,end,id=randomUUID(),revision}) {
  check(Number.isSafeInteger(start) && start>0 && Number.isSafeInteger(end) && end>=start && end-start<=40 &&
    typeof path==='string' && !/(^|\/)(?:\.|credentials(?:\/|$)|id_rsa(?:\/|$))|\.(pem|key|env|p12)$/i.test(path),
    'UNSAFE_SOURCE');
  check(['file','wiki','graphify'].includes(kind),'UNSAFE_SOURCE');
  let file;
  if(kind==='wiki') {
    check(/^[0-9a-f-]{36}\.md$/.test(path),'UNSAFE_SOURCE');
    const {wiki}=paths(ctx);
    stat(wiki,true);
    file=join(wiki,path);
  } else file=localPath(ctx.root,path,{kind:'file'});
  check(stat(file).size<=2**20,'SOURCE_TOO_LARGE');
  const bytes=read(file), hash=digest(bytes);
  check(!revision || revision===hash,'RECONSTRUCTION_SOURCE_CHANGED');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).split(/\r?\n/).slice(start-1,end).join('\n').trim();
  check(text && !text.includes('\0') && text.length<=4000,'INVALID_FRAGMENT');
  return {id,text,state:'CANDIDATE',evidence:[{source:kind==='wiki'?'wiki:'+path.slice(0,-3):path,revision:hash,
    type:kind,fragmentId:start+'-'+end,method:'reconstructed'}]};
}
// Only retain source coordinates during a reconstruction review. Re-read
// selected excerpts after explicit approval and verify the original revision.
export function reconstruct(ctx,q) {
  check(['standalone','implementer'].includes(ctx.role),'DENIED');
  const warning = 'Isolated reconstruction, not restoration. Deleted information may reappear.';
  if (!q.apply) return {preview:true,warning};
  check(ctx.userApproved,'EXPLICIT_USER_APPROVAL_REQUIRED');
  const root = mkdir(join(home(),'reconstruction',opaque(ctx.projectId)));
  if (q.reviewId) {
    const file = join(root,opaque(q.reviewId)+'.json');
    const review=load(file);
    check(review.treeId===ctx.treeId && review.projectId===ctx.projectId,'WRONG_RECONSTRUCTION_TREE');
    check(Array.isArray(q.selected) && new Set(q.selected).size===q.selected.length &&
      q.selected.every(id=>review.sources.some(c=>c.id===id)), 'INVALID_SELECTION');
    const decision=digest(JSON.stringify([...q.selected].sort()));
    check(!review.decision || review.decision===decision,'RECONSTRUCTION_ALREADY_DECIDED');
    const selected=review.sources.filter(c=>q.selected.includes(c.id)).map(c=>candidate(ctx,c));
    if(!review.decision) save(file,{...review,decision});
    return {warning,isolated:true,approvedForReview:selected,imported:0};
  }
  check(Array.isArray(q.sources) && q.sources.length>0 && q.sources.length<=50,'NAMED_SOURCES_REQUIRED');
  const id = randomUUID(), candidates=[];
  const sources=q.sources.map(({path,kind='file',start,end})=>{
    const c=candidate(ctx,{path,kind,start,end});
    candidates.push(c);
    return {path,kind,start,end,id:c.id,revision:c.evidence[0].revision};
  });
  save(join(root,id+'.json'),{projectId:ctx.projectId,treeId:ctx.treeId,sources});
  return {warning,isolated:true,reviewId:id,candidates,imported:0};
}
export async function recovery(db,ctx,q) {
  check(!['path','file','directory','dir','destination','backupPath'].some(k=>k in q),'FIXED_STORAGE_ONLY');
  if (q.command==='reconstruct') return reconstruct(ctx,q);
  if (q.command==='cleanup') {
    const registry=witness(ctx,'deletions');
    if (!registry.pending && staleExport(ctx,registry)) return {cleaned:false,stage:'CLEANUP_INCOMPLETE',
      accessBlocked:true,reason:'RETIRED_WIKI_EXPORT'};
    return cleanup(db,ctx);
  }
  if (q.command==='erase') {
    const {migration}=paths(ctx);
    if (stat(migration,false,true)) check(load(migration).phase==='complete','MIGRATION_REQUIRED');
    return erase(db,ctx,q);
  }
  ensureReadable(db,ctx);
  if (q.command==='backup') return backup(db,ctx,q.type);
  const registry = witness(ctx,'deletions');
  if (q.command==='verify') return {verified:true,manifest:verifyBundle(ctx,q.backupId,registry)};
  check(q.command==='restore','INVALID_COMMAND');
  const state = witness(ctx,'ack'), manifest = verifyBundle(ctx,q.backupId,registry);
  if (!q.apply) return {preview:true,event:manifest.event,acknowledged:state.event,generation:state.generation,
    requiresJournal:manifest.event!==state.event,legacy:manifest.legacy,possibleLoss:state.event-manifest.event};
  check(ctx.userApproved && q.operationId,'EXPLICIT_USER_APPROVAL_REQUIRED');
  if (manifest.legacy) return {isolated:true,restored:false,verified:true,
    trees:testLegacy(ctx,bundlePath(ctx,q.backupId)),reason:'Legacy originals checked in isolation; current generation unchanged'};
  check(!q.partial,'PARTIAL_RESTORE_ONLY_AFTER_LOSS');
  const op = digest(q.operationId), file=receipt(ctx,op);
  if (stat(file,false,true)) {
    const previous=load(file);
    if (previous.op===op) {
      check(previous.id===q.backupId && previous.partial===!!q.partial,'OPERATION_CONFLICT');
      return previous.result;
    }
  }
  check(ctx.generation===state.generation && (q.generation===undefined || q.generation===state.generation),
    'STALE_GENERATION');
  check(meta(db).event===state.event,'ACKNOWLEDGED_EVENT_MISMATCH');
  invalidateSearch(db);
  db.close();
  try {
    return restore(ctx,registry,state,{id:q.backupId,partial:!!q.partial,op});
  } finally {
    if (stat(switching(ctx),false,true)) finishSwitch({...ctx,fault:null},registry);
    ctx.reopen();
  }
}

// A failed open never gives implicit permission to roll back. Only a
// verifiable registry and an explicit choice of point can authorize loss.
export function restoreOffline(ctx,q) {
  check(['standalone','implementer'].includes(ctx.role),'DENIED');
  const registry=witness(ctx,'deletions'), ack=witness(ctx,'ack');
  const m=verifyBundle(ctx,q.backupId,registry);
  check(!m.legacy && !registry.pending,'RESTORABLE_BACKUP_REQUIRED');
  check(!stat(switching(ctx),false,true),'RECOVERY_IN_PROGRESS');
  const file=paths(ctx).db;
  if (stat(file,false,true)?.size) {
    try {
      underDatabase(file,db=>inspect(db,ctx,registry),true);
      throw Error('HEALTHY_DATABASE_REQUIRES_NORMAL_RESTORE');
    } catch (e) {
      if(e.code!=='DATABASE_CORRUPT' && ![11,26].includes(e.errcode)) throw e;
    }
  }
  if (!q.apply) return {preview:true,generation:ack.generation,event:m.event,acknowledged:ack.event,possibleLoss:ack.event-m.event};
  check(ctx.userApproved && q.operationId && q.partial===true && q.generation===ack.generation,
    'EXPLICIT_PARTIAL_RESTORE_REQUIRED');
  const op=digest(q.operationId);
  check(!stat(receipt(ctx,op),false,true),'OPERATION_CONFLICT');
  return restore(ctx,registry,ack,{id:m.id,partial:true,op});
}
