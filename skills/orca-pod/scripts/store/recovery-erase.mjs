import fs from 'node:fs';
import { join } from 'node:path';
import { digest } from './project.mjs';
import { check, opaque, paths, stat, fileHash, read, write, flush, save, witness, update,
  inventory, walk, syncTree, mkdir } from './recovery-files.mjs';
import { checkpoint, bundles, bundlePath, verifyBundle, meta, inspect, underDatabase } from './recovery-snapshots.mjs';
import { invalidateSearch, indexVersion } from './search.mjs';
import { publishWiki, render } from './wiki.mjs';
import { assertKnowledgeScope } from './knowledge.mjs';
import { aliasKey } from './attributes.mjs';

function locator(evidence,version) {
  // This is a digest of a locator, never of the text or the extracted value.
  const part = evidence.fragment_id ?? evidence.fragmentId ?? (version.subject+':'+(version.kind ?? 'observation'));
  return digest(JSON.stringify([evidence.origin || evidence.source || evidence.path,String(part)]));
}
export function blocked(db,ctx,q) {
  const registry = witness(ctx,'deletions');
  check(!registry.pending,'CLEANUP_INCOMPLETE');
  if (!registry.entries.length) return;
  const inputs = [q,...(q.command === 'batch' ? q.items : [])];
  for (const input of inputs) for (const item of registry.entries) {
    check(item.op!==digest(String(input.operationId)) && !item.operations.includes(digest(String(input.operationId))) &&
      ![input.knowledgeId,input.knowledge_id,input.id].some(id=>item.ids.includes(id)) &&
      !item.versions.some(v=>[input.id,input.versionId,input.expectedVersion,input.target].includes(v)),
      'DELETED');
    const evidence = input.evidence;
    for (const e of Array.isArray(evidence) ? evidence : evidence ? [evidence] : []) {
      for (const reference of [e.source,e.origin,e.fragmentId]) if (typeof reference==='string') {
        check(![...item.ids,...item.versions].some(id=>reference===id || reference==='wiki:'+id ||
          reference.endsWith('/'+id+'.md')),'DELETED_FRAGMENT');
      }
      if (item.fragments.includes(locator(e,input))) {
        // Only a new, directly witnessed user event can reuse a preference
        // location. A later import or a client-supplied role is insufficient.
        const late=Date.parse(e.observedAt) > item.erasedAt;
        const fresh=ctx.userApproved && e.method==='user' && late && e.source && e.revision &&
          !item.events.includes(digest(e.source)) && !item.revisions.includes(digest(e.revision));
        check(fresh,'DELETED_FRAGMENT');
      }
    }
  }
}

function targets(db,ids) {
  db.exec('CREATE TEMP TABLE IF NOT EXISTS retiring(id TEXT PRIMARY KEY); DELETE FROM retiring');
  const put = db.prepare('INSERT INTO retiring VALUES(?)');
  for(const id of ids) put.run(id);
}
function collect(db,ids) {
  targets(db,ids);
  const knowledge = db.prepare('SELECT * FROM knowledge WHERE id IN retiring').all();
  const versions = db.prepare('SELECT * FROM versions WHERE knowledge_id IN retiring ORDER BY event').all();
  const evidence = db.prepare(`SELECT e.*,v.subject,v.kind FROM versions v JOIN support s ON v.id=s.version_id
    JOIN evidence e ON e.id=s.evidence_id WHERE v.knowledge_id IN retiring`).all();
  const operations = db.prepare(`WITH target AS (SELECT id FROM versions WHERE knowledge_id IN retiring)
    SELECT id FROM operations WHERE event IN (
      SELECT event FROM versions WHERE knowledge_id IN retiring
      UNION SELECT event FROM support WHERE version_id IN target
      UNION SELECT event FROM tasks WHERE id IN (SELECT task_id FROM task_versions WHERE version_id IN target)
      UNION SELECT event FROM links WHERE src IN target OR dst IN target
      UNION SELECT event FROM assessments WHERE version_id IN target
      UNION SELECT event FROM utility_events WHERE version_id IN target
      UNION SELECT asked FROM questions WHERE version_id IN target
      UNION SELECT replied FROM questions WHERE version_id IN target
      UNION SELECT event FROM policy_history WHERE knowledge_id IN retiring
      UNION SELECT event FROM attribute_history WHERE attribute_id IN (SELECT attribute_id FROM facts WHERE version_id IN target)
        AND attribute_id NOT IN (SELECT attribute_id FROM facts WHERE version_id NOT IN target)
    )`).all();
  const records = new Map();
  for (const row of db.prepare(`SELECT m.tree_id,m.path,m.fragment_id,v.text,v.knowledge_id IN retiring AS gone
    FROM migration_sources m JOIN versions v ON v.id=m.version_id WHERE m.fragment_id LIKE 'item:%'
    ORDER BY m.rowid`).iterate()) {
    const key=row.tree_id+'/'+row.path;
    if (!records.has(key)) records.set(key,new Map());
    const items=records.get(key), index=Number(row.fragment_id.slice(5).split('.')[0]);
    if (!items.has(index)) items.set(index,{gone:false,keep:[]});
    if (row.gone) items.get(index).gone=true;
    else items.get(index).keep.push(row.text);
  }
  for(const [key,items] of records) {
    if (![...items.values()].some(item=>item.gone)) records.delete(key);
  }
  const dependencies = db.prepare(`WITH target AS (SELECT id FROM versions WHERE knowledge_id IN retiring)
    SELECT (SELECT count(*) FROM links WHERE src IN target OR dst IN target)
      + (SELECT count(*) FROM disputes WHERE closed IS NULL AND (src IN target OR dst IN target))
      + (SELECT count(*) FROM questions WHERE replied IS NULL AND version_id IN target) AS n`).get().n;
  return {knowledge,versions,evidence,operations,dependencies,records};
}
function content(rows) {
  const fragments = rows.versions.map(v=>v.text).filter(Boolean);
  // A shared reason (for example a common plan rationale) is not an
  // independent copy of the deleted assertion.
  for (const e of rows.evidence) {
    if (!e.fragment || e.fragment === e.fragment_id) continue;
    // A shared multi-fact citation must keep its unaffected sentences.
    if (!fragments.some(text=>e.fragment.includes(text) && text !== e.fragment)) fragments.push(e.fragment);
  }
  const literals = [...new Set(fragments.flatMap(x=>[x,JSON.stringify(x).slice(1,-1)]))]
    .filter(x=>x.length>=4).sort((a,b)=>b.length-a.length);
  const pattern=literals.map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|');
  return pattern ? new RegExp(pattern,'g') : null;
}
function redact(text,needles) {
  return needles && typeof text==='string' ? text.replace(needles,'[DELETED]') : text;
}
function redactJSON(text,needles) {
  if (!needles || typeof text!=='string' || redact(text,needles)===text) return text;
  return JSON.stringify(JSON.parse(text,(_,v)=>redact(v,needles)));
}
function redactTask(record,mapping,linked=[]) {
  // Keep the ordinal slots so a subsequent deletion still finds its exact
  // legacy item. Never infer that a task summary is an independent fact.
  record.title=record.summary='[DELETED]';
  record.tags=[];
  if(record.pipeline) {
    record.pipeline.stage=record.pipeline.planVersion='[DELETED]';
  }
  const live=linked.filter(v=>!v.gone), retired=linked.filter(v=>v.gone);
  const matched=retired.length>0 && retired.every(v=>record.items.some(item=>v.text===item.text));
  record.items=record.items.map((item,index)=>{
    const part=mapping?.get(index);
    if(mapping && !part?.gone) return item;
    if(!mapping && live.some(v=>v.text===item.text)) return item;
    if(!mapping && !retired.some(v=>v.text===item.text)) {
      if(matched) return item;
      check(!live.length && record.items.length===1,'TASK_REQUIRES_RESOLUTION');
    }
    if(part?.keep.length) {
      return {...item,text:part.keep.join(' '),sources:item.sources.map(s=>({...s,note:'[DELETED]'}))};
    }
    return {kind:item.kind,basis:'inferred',text:'[DELETED]',sources:[]};
  });
  return record;
}
function scrubTasks(db,records) {
  const linked=db.prepare(`SELECT v.text,v.knowledge_id IN retiring AS gone
    FROM task_versions t JOIN versions v ON v.id=t.version_id WHERE t.task_id=?`);
  const put=db.prepare('UPDATE tasks SET payload=? WHERE id=?');
  for(const task of db.prepare(`SELECT * FROM tasks WHERE id IN
    (SELECT task_id FROM task_versions t JOIN versions v ON v.id=t.version_id WHERE v.knowledge_id IN retiring)`).all()) {
    const record=JSON.parse(task.payload);
    const key=task.tree_id+'/.orca-pod/memory/records/'+record.taskId+'.json';
    const mapping=task.role==='migration'?records.get(key):null;
    put.run(JSON.stringify(redactTask(record,mapping,linked.all(task.id))),task.id);
  }
}
function scrubFile(file,needles,mapping) {
  const bytes = read(file);
  const text = bytes.toString('utf8');
  check(Buffer.from(text).equals(bytes),'CANNOT_SEPARATE_BINARY');
  let next = redact(text,needles);
  if (file.endsWith('.json')) {
    const payload=mapping ? JSON.stringify(redactTask(JSON.parse(text),mapping)) : text;
    next=redactJSON(payload,needles);
  }
  if (next !== text) {
    check(fileHash(file)===digest(bytes), 'CONCURRENT_EDIT');
    write(file,next);
  }
}
function scrubWiki(db,root,entry,needles) {
  if (!stat(root,true,true)) return;
  const ids=new Set(entry.ids);
  const expected=db.prepare('SELECT hash FROM wiki WHERE knowledge_id=?');
  for (const name of walk(root).reverse()) {
    const file = join(root,name);
    const id=name.slice(0,36);
    if (ids.has(id)) {
      const old=read(file).toString('utf8');
      const hash=digest(old), suffix=name.slice(36);
      const proposal=suffix.match(/^-([a-f0-9]{12})\.proposal\.md(?:\.recovered-[\w-]+)?$/);
      const original=/^\.md(?:\.previous|\.recovered-[\w-]+)?$/.test(suffix);
      // The replay journal excludes derived Wiki rows. A surviving generated
      // page is safe to remove only if it still matches byte for byte.
      const page=expected.get(id);
      const latest=original && !page && db.prepare('SELECT * FROM versions WHERE knowledge_id=? ORDER BY event DESC,rowid DESC LIMIT 1').get(id);
      check((original && (page?.hash===hash || latest && render(db,latest)===old)) ||
        (proposal && proposal[1]===hash.slice(0,12) && old.startsWith('<!-- '+id+' ')),
        'WIKI_EDIT_REQUIRES_RESOLUTION');
      publishWiki(file,old,null);
    } else if (name.startsWith('index.md')) {
      const old=read(file).toString('utf8');
      const body=old.slice(old.indexOf('\n')+1);
      const clean=redact(body.split('\n').filter(line=>!ids.has(line.match(/\]\(([\w-]+)\.md\)$/)?.[1])).join('\n'),needles);
      if (body!==clean) {
        check(old.startsWith('<!-- generated '+digest(body)+' -->\n') && digest(old)===fileHash(file),
          'WIKI_EDIT_REQUIRES_RESOLUTION');
        publishWiki(file,old,'<!-- generated '+digest(clean)+' -->\n'+clean);
      }
    } else {
      const bytes=read(file), old=bytes.toString('utf8');
      check(Buffer.from(old).equals(bytes),'CANNOT_SEPARATE_BINARY');
      const next=redact(old,needles);
      if (next!==old) {
        if (name===id+'.md') check(expected.get(id)?.hash===digest(old),'WIKI_EDIT_REQUIRES_RESOLUTION');
        publishWiki(file,old,next);
      }
    }
  }
  check(!walk(root).some(name=>ids.has(name.slice(0,36))),'WIKI_EDIT_REQUIRES_RESOLUTION');
}
function scrubRows(db,entry,needles,records,ctx,live=false) {
  targets(db,entry.ids);
  const count = db.prepare('SELECT count(*) n FROM knowledge WHERE id NOT IN retiring').get().n;
  db.exec('PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
  try {
    scrubTasks(db,records);
    const attributes = db.prepare(`SELECT DISTINCT attribute_id FROM facts WHERE version_id IN
      (SELECT id FROM versions WHERE knowledge_id IN retiring)`).all();
    db.exec(`DELETE FROM evidence WHERE id IN (SELECT evidence_id FROM support JOIN versions v ON v.id=version_id WHERE v.knowledge_id IN retiring)
      AND NOT EXISTS (SELECT 1 FROM support JOIN versions v ON v.id=version_id WHERE evidence_id=evidence.id AND v.knowledge_id NOT IN retiring)`);
    db.exec('DELETE FROM knowledge WHERE id IN retiring');
    for (const {attribute_id} of attributes) {
      db.prepare('DELETE FROM attributes WHERE id=? AND NOT EXISTS(SELECT 1 FROM facts WHERE attribute_id=?)').run(attribute_id,attribute_id);
    }
    const hide = db.prepare("UPDATE operations SET hash=NULL,result='{}' WHERE id=?");
    for (const op of db.prepare('SELECT id FROM operations').iterate()) if (entry.operations.includes(digest(op.id))) hide.run(op.id);
    // Remove secondary quotations without deleting other versions of the same
    // task or other evidence grounded in the same source.
    db.function('orca_scrub',{directOnly:true},value=>redact(value,needles));
    db.function('orca_json',{directOnly:true},value=>redactJSON(value,needles));
    const alias=db.prepare('DELETE FROM aliases WHERE attribute_id=? AND name=?');
    const affected=new Set();
    for (const row of db.prepare('SELECT * FROM attribute_history WHERE details<>orca_scrub(details)').all()) {
      const {name,aliases=[],prior}=JSON.parse(row.details);
      for (const value of [name,prior,...aliases]) {
        if (value===redact(value,needles)) continue;
        const key=aliasKey(value);
        if (alias.run(row.attribute_id,key).changes) affected.add(row.attribute_id);
      }
    }
    const json=new Set(['payload','metadata','details','units','pending','grounds','summary','result','attributes']);
    const eventKeys={source_history:'event',tasks:'event',links:'event',disputes:'event',questions:'asked',
      assessments:'event',applicability:'since',maintenance:'event',operations:'event',versions:'event',attribute_history:'event'};
    const changedEvents=new Set();
    for (const [table,columns] of Object.entries({
      evidence:['fragment','source','origin','fragment_id','path'],source_history:['path'],
      tasks:['payload'],links:['reason'],disputes:['resolution','next'],
      wiki:['base','pending'],questions:['question','reply_ref'],assessments:['reason','grounds'],
      applicability:['reason'],maintenance:['summary'],operations:['result'],
      versions:['subject','text','rationale','attributes'],knowledge:['subject'],
      migration_sources:['metadata'],attributes:['name','definition','units'],
      attribute_history:['details'],facts:['value','unit','normalized']
    })) {
      for (const key of columns) {
        const fn=json.has(key)?'orca_json':'orca_scrub';
        const sql=`UPDATE ${table} SET ${key}=${fn}(${key}) WHERE typeof(${key})='text' AND ${fn}(${key})<>${key}`;
        if (eventKeys[table]) {
          for(const row of db.prepare(sql+' RETURNING '+eventKeys[table]+' AS event').all()) changedEvents.add(row.event);
        } else db.exec(sql);
      }
    }
    const clearHash=db.prepare('UPDATE operations SET hash=NULL WHERE event=?');
    for (const event of changedEvents) clearHash.run(event);
    for (const row of db.prepare('SELECT knowledge_id,base,hash FROM wiki').all()) {
      const hash=digest(row.base);
      if (hash!==row.hash) db.prepare('UPDATE wiki SET hash=? WHERE knowledge_id=?').run(hash,row.knowledge_id);
    }
    const changed=db.prepare(`SELECT v.* FROM versions v JOIN search_content c ON c.version_id=v.id
      WHERE v.text<>c.statement OR v.rationale<>c.rationale OR v.subject<>c.title OR c.aliases<>orca_scrub(c.aliases)`).all();
    const forAttribute=db.prepare('SELECT v.* FROM versions v JOIN facts f ON f.version_id=v.id WHERE f.attribute_id=?');
    for (const attr of affected) changed.push(...forAttribute.all(attr));
    // A prepared process must not retain erased text in a closure.
    needles=null;
    for(const row of changed) indexVersion(db,row);
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='search_fts'").get()) {
      // FTS5 keeps obsolete terms in segments even with sqlite secure_delete.
      db.exec("INSERT INTO search_fts(search_fts) VALUES('delete-all')");
      db.exec("INSERT INTO search_fts(search_fts) VALUES('rebuild')");
    }
    if (live && !db.prepare('SELECT 1 FROM operations WHERE id=?').get('erase-'+entry.op)) {
      const {generation,event}=db.prepare('UPDATE meta SET event=event+1 RETURNING generation,event').get();
      db.prepare('INSERT INTO operations VALUES(?,?,?,?,?,?,?,?,?)').run('erase-'+entry.op,generation,event,
        null,'service','service',null,null,'{}');
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  finally { needles=null; }
  db.exec('VACUUM');
  check(!db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy,'CLEANUP_READERS_BUSY');
  check(db.prepare('SELECT count(*) n FROM knowledge').get().n === count, 'NEIGHBOUR_LOST');
  inspect(db,ctx,{entries:[entry]});
}
function transformBundle(ctx,id,registry,entry,needles,records) {
  const root = bundlePath(ctx,id), old = root+'.old', draft = root+'.new';
  if (!stat(root,true,true) && stat(old,true,true)) fs.renameSync(old,root);
  const manifest = verifyBundle(ctx,id,registry,{scrubbing:true});
  if (manifest.deletionRevision === registry.revision) {
    verifyBundle(ctx,id,{...registry,pending:null});
    if (stat(old,true,true)) fs.rmSync(old,{recursive:true});
    return;
  }
  if (stat(draft,true,true)) fs.rmSync(draft,{recursive:true});
  syncTree(root,mkdir(draft));
  if (manifest.legacy) {
    // Drop only the *derived* legacy index. It can contain copies of other
    // sources and vectors; all original Markdown and record files survive.
    for (const name of walk(draft)) {
      if (name === 'manifest.json') continue;
      const file = join(draft,name);
      if (name.includes('/.index/')) fs.unlinkSync(file);
      else scrubFile(file,needles,records.get(name));
    }
  } else {
    underDatabase(join(draft,'memory.sqlite'),db=>{
      scrubWiki(db,join(draft,'wiki'),entry,needles);
      scrubRows(db,entry,needles,records,ctx);
    });
  }
  const next = {...manifest,files:inventory(draft),deletionRevision:registry.revision,redactedAt:new Date().toISOString()};
  save(join(draft,'manifest.json'),next);
  verifyBundle(ctx,id,{...registry,pending:null},{dir:draft});
  verifyBundle(ctx,id,registry,{scrubbing:true});
  fs.renameSync(root,old); flush(paths(ctx).backups);
  fs.renameSync(draft,root); flush(paths(ctx).backups);
  verifyBundle(ctx,id,{...registry,pending:null});
  fs.rmSync(old,{recursive:true}); flush(paths(ctx).backups);
}
function report(registry) {
  return {accessBlocked:true,cleaned:!registry.pending,pending:!!registry.pending,stage:registry.pending ? 'CLEANUP_INCOMPLETE' : 'CLEAN',
    deletionRevision:registry.revision,remaining:registry.pending?.remaining.length ?? 0};
}
export function cleanup(db,ctx) {
  let registry = witness(ctx,'deletions');
  if (!registry.pending) return report(registry);
  const entry = registry.entries.at(-1), {wiki,backups} = paths(ctx);
  invalidateSearch(db);
  const rows = collect(db,entry.ids), needles = content(rows);
  try {
    for (const id of registry.pending.remaining) {
      transformBundle(ctx,id,registry,entry,needles,rows.records);
      registry = update(ctx,'deletions',registry,{...registry,pending:{...registry.pending,
        remaining:registry.pending.remaining.filter(item=>item!==id)}});
      ctx.fault?.('after-bundle-cleanup');
    }
    // A pre-publication draft is disposable only if no bundle points to it.
    for (const name of fs.readdirSync(backups)) {
      if (/^\.switch-[a-f0-9-]{36}$/.test(name)) {
        const dir=join(backups,name);
        // A quarantined corrupt survivor is still a managed copy. Never
        // discard it or report complete erasure while it cannot be checked.
        if (walk(dir).length) underDatabase(join(dir,'memory.sqlite'),copy=>scrubRows(copy,entry,needles,rows.records,ctx));
      }
      if (/^\.stage-[a-f0-9-]{36}$/.test(name)) {
        const file = join(backups,name);
        walk(file); fs.rmSync(file,{recursive:true});
      }
    }
    scrubWiki(db,wiki,entry,needles);
    scrubRows(db,entry,needles,rows.records,ctx,true);
    const ack = witness(ctx,'ack');
    checkpoint(db,ctx,ack,registry);
    ctx.fault?.('after-primary-cleanup');
    registry = update(ctx,'deletions',registry,{...registry,pending:null});
    return report(registry);
  } catch (e) {
    return {...report(registry),reason:/^[A-Z_]+$/.test(e.code ?? '') ? e.code : 'CLEANUP_REQUIRES_ATTENTION'};
  }
}
export function erase(db,ctx,q) {
  const registry = witness(ctx,'deletions');
  const ids=(q.knowledgeIds??[q.knowledgeId]).map(opaque);
  check(ids.length>0 && ids.length<=5000 && ids.length===new Set(ids).size,'INVALID_DELETION_TARGET');
  const previous = registry.entries.find(x=>x.op===digest(String(q.operationId)));
  const fingerprint=digest(JSON.stringify([ids,q.expectedVersion,q.observedAt,q.apply]));
  if (previous) { check(previous.fingerprint===fingerprint,'OPERATION_CONFLICT'); return registry.pending ? cleanup(db,ctx) : report(registry); }
  check(!registry.pending,'CLEANUP_INCOMPLETE');
  const rows = collect(db,ids), knowledge = rows.knowledge[0];
  check(rows.knowledge.length===ids.length,'UNKNOWN_KNOWLEDGE');
  for(const id of ids) assertKnowledgeScope(db,ctx,id);
  if (!q.apply) return {preview:true,knowledgeIds:ids,retention:knowledge.retention,pinned:rows.knowledge.some(k=>k.pinned),count:ids.length,dependencies:rows.dependencies,
    versions:rows.versions.length,backups:bundles(ctx).length};
  const {generation} = meta(db);
  check(ctx.generation===generation && (q.generation===undefined || q.generation===generation),'STALE_GENERATION');
  const policy = rows.knowledge.every(knowledge=>!knowledge.pinned && knowledge.retention !== 'PERMANENT' && !rows.dependencies &&
    ((knowledge.retention === 'PERSISTENT' && ctx.maintenance) ||
     (knowledge.retention === 'TEMPORARY' && knowledge.expires && knowledge.expires === ctx.expiryEvent) ||
     knowledge.retention === 'DISPOSABLE'));
  check(ctx.userApproved || policy,'DENIED');
  check(q.operationId && !db.prepare('SELECT id FROM operations WHERE id=?').get(q.operationId),'OPERATION_CONFLICT');
  if (q.expectedVersion) check(rows.versions.at(-1)?.id === q.expectedVersion, 'VERSION_CONFLICT');
  const erasedAt=ctx.userApproved && q.observedAt ? Date.parse(q.observedAt) : Date.now();
  check(Number.isFinite(erasedAt),'INVALID_DELETION_TIME');
  const entry = {ids,op:digest(q.operationId),fingerprint,erasedAt,
    events:[...new Set(rows.evidence.map(e=>digest(e.source)))],
    revisions:[...new Set(rows.evidence.filter(e=>e.revision).map(e=>digest(e.revision)))],
    versions:rows.versions.map(v=>v.id),
    operations:rows.operations.map(o=>digest(o.id)), fragments:[...new Set(rows.evidence.map(e=>locator(e,e)))]};
  const pending = {remaining:bundles(ctx)};
  ctx.fault?.('before-deletion-barrier');
  update(ctx,'deletions',registry,{revision:registry.revision+1,entries:[...registry.entries,entry],pending});
  invalidateSearch(db);
  ctx.fault?.('after-deletion-barrier');
  return cleanup(db,ctx);
}
