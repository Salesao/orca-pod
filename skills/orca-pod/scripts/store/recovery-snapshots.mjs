import fs from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {initializeUtility} from './utility.mjs';
import { validateMemory } from '../memory-format.mjs';
import { digest } from './project.mjs';
import { check, opaque, paths, mkdir, stat, fileHash, read, write, flush, save, load, witness, update,
  inventory, verifyInventory, syncTree, staleExport } from './recovery-files.mjs';

export const meta = db => db.prepare('SELECT * FROM meta').get();
export function inspect(db,ctx,registry) {
  const row = meta(db);
  check(row?.project_id === ctx.projectId, 'WRONG_PROJECT');
  check(row.schema_version === 1 && db.prepare('PRAGMA user_version').get().user_version === 1, 'UNSUPPORTED_SCHEMA');
  check(db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok'
    && !db.prepare('PRAGMA foreign_key_check').get(), 'DATABASE_CORRUPT');
  const forbidden=db.prepare('SELECT 1 FROM knowledge WHERE id=?');
  for (const entry of registry.entries) for (const id of entry.ids) check(!forbidden.get(id),'DELETION_BARRIER');
  return row;
}
export function underDatabase(file, callback, readonly=false) {
  stat(file);
  for (const suffix of ['-wal','-shm','-journal']) stat(file+suffix,false,true);
  const db = new DatabaseSync(file,{readOnly:readonly,allowExtension:false});
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; PRAGMA trusted_schema=OFF');
    return callback(db);
  } finally { db.close(); }
}
export function snapshot(db,file,light=false) {
  check(!stat(file,false,true), 'SNAPSHOT_EXISTS');
  db.prepare('VACUUM INTO ?').run(file);
  fs.chmodSync(file,0o600);
  underDatabase(file,copy=>{
    copy.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;');
    if (light && copy.prepare("SELECT 1 FROM sqlite_schema WHERE name='search_vectors'").get()) {
      copy.exec('DELETE FROM search_vectors; VACUUM');
    }
  });
  const fd = fs.openSync(file,'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
export function bundlePath(ctx,id) {
  return join(paths(ctx).backups,'set-'+opaque(id));
}
// Exercise a legacy restoration in an isolated tree. It never writes to the
// old project path and never invokes the old engine. Empty structural folders
// need no archived data. Report dependencies outside the copy separately.
export function testLegacy(ctx,dir) {
  const temp=mkdir(join(paths(ctx).backups,'.stage-'+randomUUID()));
  const restored=[];
  try {
    for(const treeId of fs.readdirSync(dir).filter(name=>name!=='manifest.json')) {
      const root=mkdir(join(temp,opaque(treeId)));
      syncTree(join(dir,treeId),root);
      for(const sub of ['records','deltas','.index']) mkdir(join(root,'.orca-pod','memory',sub));
      const {pages,records,warnings,errors}=validateMemory(root);
      check(!errors.length && pages.length>0,'INVALID_LEGACY_RESTORE');
      restored.push({treeId,pages:pages.length,records:records.length,externalDependencies:warnings.length});
    }
    check(restored.length,'EMPTY_LEGACY_BACKUP');
    return restored;
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
}
export function verifyBundle(ctx,id,registry,{dir=bundlePath(ctx,id),scrubbing=false}={}) {
  stat(dir,true);
  const m = load(join(dir,'manifest.json'));
  check(m.id === id && m.projectId === ctx.projectId && m.format === 1, 'WRONG_BACKUP');
  check(scrubbing || (m.deletionRevision === registry.revision && !registry.pending), 'DELETION_BARRIER');
  verifyInventory(dir,m);
  if (!m.legacy) {
    const row = underDatabase(join(dir,'memory.sqlite'),db=>inspect(db,ctx,scrubbing ? {entries:[]} : registry),true);
    check(row.generation === m.generation && row.event === m.event && row.schema_version === m.schema, 'BACKUP_EVENT_MISMATCH');
  } else testLegacy(ctx,dir);
  return m;
}
export function bundles(ctx) {
  const known=witness(ctx,'deletions').sets ?? [];
  const visible=fs.readdirSync(paths(ctx).backups).filter(id=>/^set-[a-f0-9-]{36}$/.test(id)).map(id=>opaque(id.slice(4)));
  return [...new Set([...known,...visible])];
}
export function prune(ctx,registry) {
  const groups = {Lightweight:[],Full:[]};
  for (const id of bundles(ctx)) {
    const m = load(join(bundlePath(ctx,id),'manifest.json'));
    if (!m.legacy && !m.preserve) groups[m.type].push(m);
  }
  for (const group of Object.values(groups)) {
    group.sort((a,b)=>b.created.localeCompare(a.created));
    for (const old of group.slice(6)) {
      verifyBundle(ctx,old.id,registry);
      registry=update(ctx,'deletions',registry,{sets:registry.sets.filter(id=>id!==old.id)});
      fs.rmSync(bundlePath(ctx,old.id),{recursive:true});
    }
  }
}
// Legacy backups are an inventory of original files. No old search index is
// used to construct facts. Online SQLite snapshots include committed WAL pages.
export function backup(db,ctx,type='Full',{legacy,preserve=false}={}) {
  check(['Lightweight','Full'].includes(type),'INVALID_BACKUP_TYPE');
  const registry = witness(ctx,'deletions');
  check(!registry.pending && !staleExport(ctx,registry),'CLEANUP_INCOMPLETE');
  const row = meta(db), id = randomUUID();
  const {backups,wiki} = paths(ctx), dir = mkdir(join(backups,'.stage-'+id));
  try {
    const manifest = {id,format:1,type,projectId:ctx.projectId,created:new Date().toISOString(),
      generation:row.generation,event:row.event,schema:row.schema_version,legacy:!!legacy,preserve,
      operationId:db.prepare('SELECT id FROM operations ORDER BY event DESC LIMIT 1').get()?.id ?? null,
      deletionRevision:registry.revision, dependencies:[],ready:true};
    if (legacy) legacy(dir);
    else {
      snapshot(db,join(dir,'memory.sqlite'),type === 'Lightweight');
      if (stat(wiki,true,true)) syncTree(wiki,mkdir(join(dir,'wiki')));
    }
    manifest.files = inventory(dir);
    save(join(dir,'manifest.json'),manifest);
    verifyBundle(ctx,id,registry,{dir});
    check(witness(ctx,'deletions').serial === registry.serial && row.event === meta(db).event,'STALE_BACKUP');
    ctx.fault?.('before-backup-publication');
    fs.renameSync(dir,bundlePath(ctx,id)); flush(backups);
    const tracked=update(ctx,'deletions',registry,{sets:[...(registry.sets??[]),id]});
    ctx.fault?.('after-backup-publication');
    prune(ctx,tracked);
    return {backupId:id, type, generation:row.generation, event:row.event,
      deletionRevision:registry.revision, verified:true, bytes:manifest.files.reduce((s,f)=>s+f.size,0)};
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}

// Incremental primary changesets are published BEFORE acknowledging each
// operation. A second witness is outside the backup tree. One compacted base
// and at most 256 changesets/16 MiB make up a recovery chain.
export function checkpoint(db,ctx,prior,registry) {
  const {tail} = paths(ctx), row = meta(db), name = randomUUID();
  const file = join(tail,name+'.sqlite');
  snapshot(db,file,true);
  underDatabase(file,copy=>inspect(copy,ctx,registry),true);
  const latest = update(ctx,'ack',prior,{
    generation:row.generation,event:row.event,deletionRevision:registry.revision,
    base:name,baseEvent:row.event,baseHash:fileHash(file),chain:null,bytes:0});
  for (const filename of fs.readdirSync(tail)) if (filename !== name+'.sqlite') {
    const stale = join(tail,filename);
    stat(stale); fs.unlinkSync(stale);
  }
  flush(tail);
  return latest;
}
export function beginLog(db,ctx) {
  const registry = witness(ctx,'deletions');
  check(!registry.pending, 'CLEANUP_INCOMPLETE');
  let ack = witness(ctx,'ack');
  const row = meta(db);
  check(ack.generation === row.generation && ack.event <= row.event && ack.deletionRevision === registry.revision,
    'ACKNOWLEDGED_EVENT_MISMATCH');
  if (ack.event < row.event) ack = checkpoint(db,ctx,ack,registry);
  // Restrict sessions to named primary tables. FTS shadow pages, cached
  // vectors, delivery receipts and search terms have no replay semantics.
  const sessions = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'search_*' AND name NOT GLOB 'sqlite_*' AND name<>'wiki'").all()
    .map(({name})=>db.createSession({table:name}));
  return {ack,registry,sessions,close(){for (const s of sessions.splice(0)) s.close();}};
}
export function finishLog(db,ctx,log) {
  const {ack,registry,sessions} = log;
  let bytes;
  try { bytes = Buffer.concat(sessions.map(s=>s.changeset())); } finally { log.close(); }
  const row = meta(db);
  check(witness(ctx,'deletions').serial === registry.serial && row.generation === ack.generation,
    'STALE_GENERATION');
  if (row.event === ack.event || row.event !== ack.event+1 || !bytes.length
    || row.event-ack.baseEvent >= 256 || bytes.length+ack.bytes >= 16*1024*1024) {
    return checkpoint(db,ctx,ack,registry);
  }
  const hash = digest(bytes);
  const chain = digest(JSON.stringify([ack.chain,row.event,hash]));
  write(join(paths(ctx).tail,ack.base+'-'+row.event+'.changeset'),bytes);
  return update(ctx,'ack',ack,{...ack,event:row.event,chain,bytes:ack.bytes+bytes.length});
}
export function replay(ctx,ack,registry,target) {
  const {tail} = paths(ctx), base = opaque(ack.base), source = join(tail,base+'.sqlite');
  check(ack.deletionRevision === registry.revision && fileHash(source) === ack.baseHash, 'RECOVERY_BASE_INVALID');
  check(!stat(target,false,true),'RECOVERY_TARGET_EXISTS');
  fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);
  return underDatabase(target,db=>{
    let chain = null, reached = ack.baseEvent;
    check(inspect(db,ctx,registry).event === reached,'RECOVERY_BASE_INVALID');
    initializeUtility(db);
    // A changeset includes both sides of cascades. Verify all keys after
    // applying it rather than running cascades a second time during replay.
    db.exec('PRAGMA foreign_keys=OFF');
    try {
      for (let event=ack.baseEvent+1;event<=ack.event;event++) {
        const bytes = read(join(tail,base+'-'+event+'.changeset'));
        chain = digest(JSON.stringify([chain,event,digest(bytes)]));
        check(db.applyChangeset(bytes) && meta(db).event === event,'INVALID_CHANGESET');
        reached=event;
      }
      check(chain === ack.chain && meta(db).generation === ack.generation,'INVALID_ACK_CHAIN');
    } catch {
      throw new Error('RECOVERY_GAP: verified base '+ack.baseEvent+', replay reached '+reached+', acknowledged '+ack.event);
    }
    db.exec('PRAGMA foreign_keys=ON');
    return inspect(db,ctx,registry);
  });
}
