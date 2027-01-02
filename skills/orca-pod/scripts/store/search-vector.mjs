import fs from 'node:fs';
import {join} from 'node:path';
import {modelProfile,localModelPresent} from '../memory-model.mjs';
import {checkVector,cosine} from '../memory-vectors.mjs';
import {visibility} from './knowledge.mjs';
import {profiles} from './search-profiles.mjs';
import {hash,keyFor,encoder} from './search-queue.mjs';
import {passage,chunks} from './search-index.mjs';

export const local = (ctx,q) => ctx.mode==='local' && q.mode!=='basic' && q.vector!=='off';
// A future applicability boundary changes even a cached empty result without
// a database write. Both MAX lookups use their own single-column indexes.
export function stamp(db) {
  const now=new Date().toISOString();
  return db.prepare(`SELECT generation,event,
    (SELECT max(valid_from) FROM applicability WHERE valid_from<=?) AS since,
    (SELECT max(valid_to) FROM applicability WHERE valid_to<=?) AS until FROM meta`).get(now,now);
}
export function checkStamp(db,ctx,expected) {
  ctx.check?.();
  const actual = stamp(db);
  if (actual.generation !== expected.generation || actual.generation !== ctx.generation) throw new Error('STALE_GENERATION');
  if (actual.event !== expected.event || actual.since!==expected.since || actual.until!==expected.until)
    throw new Error('STALE_SNAPSHOT');
  if (ctx.signal?.aborted) throw new Error('E5 request cancelled');
}
export function assetStamp() {
  try {
    if (!localModelPresent()) return null;
    const profile=modelProfile();
    return keyFor([profile.file,...profile.files.map(f=>f.file),profile.file+'.thin'].map(file=>{
      const {dev,ino,size,mtimeNs,ctimeNs}=fs.statSync(join(profile.directory,file),{bigint:true});
      return [dev,ino,size,mtimeNs,ctimeNs].join('/');
    }));
  } catch { return null; }
}
function model(ctx,d) {
  const assets=assetStamp();
  if (!assets) throw new Error('E5 runtime or weights missing');
  const profile = modelProfile('e5-small',ctx.setting?.device ?? 'cpu');
  d.requestedDevice = ctx.setting?.preference ?? profile.device;
  d.device = profile.device;
  d.space = keyFor([profile.space, 'passage-v2','f32le-384']);
  return {...profile,assets};
}

function unpack(row) {
  if (row.vector?.length !== 1536 || hash(row.vector)!==row.checksum) throw new Error('E5 vector checksum failed');
  const bytes = new Float32Array(384);
  new Uint8Array(bytes.buffer).set(row.vector);
  return checkVector(bytes,384);
}

async function populate(db,ctx,q,d,limits,profile,expected,expires) {
  const view = visibility(db,ctx,q);
  const from = ` FROM search_chunks c JOIN versions v ON v.id=c.version_id
    LEFT JOIN search_vectors b ON b.version_id=v.id AND b.begin=c.begin AND b.space=? AND b.input_hash=c.input_hash
    WHERE (${view.sql})`;
  const args = [d.space,...view.params];
  const missing = db.prepare(`SELECT v.id,v.subject,v.text,c.begin,c.end,c.input_hash ${from} AND b.vector IS NULL LIMIT ?`);
  const reuse = db.prepare('SELECT vector,checksum FROM search_vectors WHERE space=? AND input_hash=? LIMIT 1');
  const publish = db.prepare(`INSERT OR REPLACE INTO search_vectors(version_id,begin,space,input_hash,vector,checksum)
    SELECT c.version_id,c.begin,?,c.input_hash,?,? FROM search_chunks c JOIN versions v ON v.id=c.version_id
    WHERE v.id=? AND c.begin=? AND c.input_hash=? AND (${view.sql})`);
  const maximum = q.all ? limits.scan : limits.encode;
  d.created = 0;
  d.reused = 0;
  while (d.created < maximum) {
    // Materialize a small pending batch and release the SQLite cursor before
    // awaiting the worker. Parallel requests can commit or invalidate it.
    const batch = missing.all(...args, Math.min(16, maximum-d.created));
    if (!batch.length) break;
    for (const row of batch) {
      if (performance.now() > expires) throw new Error('E5 indexing deadline exceeded');
      const text = passage(row.subject,row.text,row.begin,row.end);
      if (hash(text) !== row.input_hash) throw new Error('Invalid E5 source fingerprint');
      const reusable = reuse.get(d.space,row.input_hash);
      const vector = reusable ? unpack(reusable)
        : await encoder(ctx).encode(text,'document',ctx,profile,limits,d,expires);
      checkStamp(db,ctx,expected);
      if (reusable) d.reused++;
      if (!publish.run(d.space,vector,hash(vector),row.id,row.begin,row.input_hash,...view.params).changes)
        throw new Error('STALE_SNAPSHOT');
      d.created++;
    }
  }
  const {total,indexed} = db.prepare('SELECT count(*) AS total,count(b.version_id) AS indexed'+from).get(...args);
  d.chunks = total;
  d.vectors = indexed;
  d.partial = indexed < total;
  if (d.partial) d.reason = 'E5 index incomplete';
}

export async function reindex(db,ctx,q={}) {
  const d = {mode:'basic',selection:ctx.mode,encoded:0};
  if (!local(ctx,q)) return d;
  const limits = profiles(ctx.profiles).customResources;
  try {
    const profile = model(ctx,d);
    await populate(db,ctx,{history:true,proposals:true,all:q.all===true},d,limits,profile,stamp(db),
      performance.now()+limits.waitMs);
    d.mode = 'local';
  } catch (error) {
    ctx.check?.();
    if (error.message==='STALE_GENERATION') throw error;
    d.reason = error.message;
    d.partial = true;
  }
  return d;
}

export async function semantic(db,ctx,q,d,expected,limits,depth) {
  const expires = performance.now()+limits.waitMs;
  const profile = model(ctx,d);
  const query = q.value;
  const queries = [];
  for (const {begin,end} of chunks(query)) {
    if (queries.length===4) { d.unprocessedFrom=begin; break; }
    queries.push(await encoder(ctx).encode(query.slice(begin,end),'query',ctx,profile,limits,d,expires));
    checkStamp(db,ctx,expected);
  }
  await populate(db,ctx,{...q,all:false},d,limits,profile,expected,expires);
  checkStamp(db,ctx,expected);
  const view = visibility(db,ctx,q);
  const rows = db.prepare(`SELECT b.version_id AS id,b.vector,b.checksum,b.begin,c.end,v.rowid AS ordinal
    FROM search_vectors b JOIN versions v ON v.id=b.version_id JOIN search_chunks c
      ON c.version_id=b.version_id AND c.begin=b.begin AND c.input_hash=b.input_hash
    WHERE b.space=? AND (${view.sql}) LIMIT ?`);
  const best = [];
  const order = (a,b)=>b.cosine-a.cosine || a.ordinal-b.ordinal;
  d.scanned = 0;
  // Statement.iterate uses a single SQLite row buffer per step. Only the
  // best chunk of each of the top depth versions remains on the JS heap.
  for (const row of rows.iterate(d.space,...view.params,limits.scan)) {
    if (d.scanned%128===0 && performance.now()>expires) break;
    const vector = unpack(row);
    const value = Math.max(...queries.map(other=>cosine(vector,other)));
    d.scanned++;
    if (best.length===depth && value < best.at(-1).cosine) continue;
    const prior = best.findIndex(hit=>hit.id===row.id);
    if (prior>=0 && best[prior].cosine>=value) continue;
    if (prior>=0) best.splice(prior,1);
    best.push({id:row.id,cosine:value,begin:row.begin,end:row.end,ordinal:row.ordinal});
    best.sort(order);
    if (best.length>depth) best.pop();
  }
  if (d.scanned < d.vectors) {
    d.partial=true;
    d.reason='E5 scan budget reached';
  }
  if (profile.assets!==assetStamp()) throw new Error('E5 assets changed');
  return {best,assets:profile.assets};
}
