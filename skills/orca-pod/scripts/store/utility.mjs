import {keyFor} from './search-queue.mjs';
import {visibility} from './knowledge.mjs';

// Additive v1 extension. Unredeemed, short-lived tickets are derived data.
// Only explicit observations are journalled. Never persist query or card text.
export function initializeUtility(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS search_receipts(
    receipt TEXT PRIMARY KEY, actor TEXT NOT NULL, version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
    bytes INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS utility_events(
    receipt TEXT PRIMARY KEY, event INTEGER NOT NULL, tree_id TEXT NOT NULL, role TEXT NOT NULL,
    version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
    bytes INTEGER NOT NULL, tokens INTEGER, used INTEGER NOT NULL, located INTEGER NOT NULL,
    avoided INTEGER NOT NULL, solved INTEGER NOT NULL, incorrect INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS utility_version ON utility_events(version_id,tree_id,event);`);
}
const actor=ctx=>keyFor([ctx.projectId,ctx.treeId,ctx.generation,ctx.task,ctx.session,ctx.agent,ctx.role]);
const mutable=ctx=>ctx.snapshot==null && !ctx.changesOnly && ['standalone','implementer'].includes(ctx.role);
export function ticket(ctx,q,request,id) {
  if(mutable(ctx) && !q.history && q.knownAt==null && q.at==null && q.track!==false)
    return keyFor([actor(ctx),request,id]).slice(0,32);
}

export function issue(db,ctx,cards) {
  const write=db.prepare('INSERT OR IGNORE INTO search_receipts VALUES(?,?,?,?)');
  for(const card of cards) if(card.receipt)
    write.run(card.receipt,actor(ctx),card.id,Buffer.byteLength(JSON.stringify(card)));
  db.exec('DELETE FROM search_receipts WHERE rowid <= (SELECT rowid FROM search_receipts ORDER BY rowid DESC LIMIT 1 OFFSET 4096)');
}

export function recordUtility(db,ctx,q,event) {
  if(!mutable(ctx)) throw Error('Read-only role');
  if(!Array.isArray(q.items)||!q.items.length||q.items.length>100) throw Error('Expected utility items');
  const view=visibility(db,ctx,{});
  const get=db.prepare(`SELECT r.* FROM search_receipts r JOIN versions v ON v.id=r.version_id
    WHERE receipt=? AND actor=? AND (`+view.sql+')');
  const write=db.prepare('INSERT INTO utility_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
  for(const item of q.items) {
    const {receipt,used,located=false,avoided=false,solved,incorrect=false,tokens=null}=item||{};
    if(typeof receipt!=='string'||![used,located,avoided,solved,incorrect].every(f=>typeof f==='boolean')||
       (!used && (located||avoided)) || (tokens!=null && (!Number.isSafeInteger(tokens)||tokens<0||tokens>1000000)))
      throw Error('Invalid utility observation');
    const card=get.get(receipt,actor(ctx),...view.params);
    if(!card) throw Error('Unknown, expired or consumed receipt');
    write.run(receipt,event,ctx.treeId,ctx.role,card.version_id,card.bytes,tokens,+used,+located,+avoided,+solved,+incorrect);
    db.prepare('DELETE FROM search_receipts WHERE receipt=?').run(receipt);
  }
  return {recorded:q.items.length};
}

// Evidence and eligibility are unaffected. A small, bounded ordering hint
// is available only in the same live tree, after multiple observations.
export function utility(db,ctx,id) {
  if(ctx.snapshot!=null || ctx.changesOnly) return;
  const row=db.prepare(`SELECT count(*) samples,sum(used) used,sum(located) located,sum(avoided) avoided,
    sum(solved) solved,sum(incorrect) incorrect,sum(bytes) bytes,sum(tokens) tokens,count(tokens) measured
    FROM (SELECT * FROM utility_events WHERE version_id=? AND tree_id=? ORDER BY event DESC LIMIT 64)`)
    .get(id,ctx.treeId);
  if(row.samples) return row;
}
