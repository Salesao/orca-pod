import {tokens} from '../memory-chunks.mjs';
import {initializeUtility} from './utility.mjs';
import {hash} from './search-queue.mjs';

// External-content FTS keeps its postings in the project database and avoids a
// second copy of the input inside FTS. All derivatives live under one FK root.
export function initializeSearch(db) {
  initializeUtility(db);
  db.exec(`
    CREATE INDEX IF NOT EXISTS search_valid_from ON applicability(valid_from);
    CREATE INDEX IF NOT EXISTS search_valid_to ON applicability(valid_to);
    CREATE TABLE IF NOT EXISTS search_content(
      rowid INTEGER PRIMARY KEY,
      version_id TEXT UNIQUE NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
      title TEXT, statement TEXT, aliases TEXT, parts TEXT, rationale TEXT
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(title, statement, aliases, parts, rationale,
      content=search_content, content_rowid=rowid, tokenize='unicode61 remove_diacritics 2');
    INSERT INTO search_fts(search_fts,rank) VALUES('secure-delete',1);
    CREATE TRIGGER IF NOT EXISTS search_add AFTER INSERT ON search_content BEGIN
      INSERT INTO search_fts(rowid,title,statement,aliases,parts,rationale)
      VALUES(new.rowid,new.title,new.statement,new.aliases,new.parts,new.rationale);
    END;
    CREATE TRIGGER IF NOT EXISTS search_remove AFTER DELETE ON search_content BEGIN
      INSERT INTO search_fts(search_fts,rowid,title,statement,aliases,parts,rationale)
      VALUES('delete',old.rowid,old.title,old.statement,old.aliases,old.parts,old.rationale);
    END;
    CREATE TABLE IF NOT EXISTS search_terms(
      version_id TEXT NOT NULL REFERENCES search_content(version_id) ON DELETE CASCADE,
      term TEXT NOT NULL, PRIMARY KEY(version_id,term)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS exact_terms ON search_terms(term);
    CREATE TABLE IF NOT EXISTS search_chunks(
      version_id TEXT NOT NULL REFERENCES search_content(version_id) ON DELETE CASCADE,
      begin INTEGER NOT NULL, end INTEGER NOT NULL, input_hash TEXT NOT NULL,
      PRIMARY KEY(version_id,begin), CHECK(begin>=0 AND end>begin)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS search_vectors(
      version_id TEXT NOT NULL, begin INTEGER NOT NULL, space TEXT NOT NULL,
      input_hash TEXT NOT NULL, vector BLOB NOT NULL CHECK(length(vector)=1536), checksum TEXT NOT NULL,
      PRIMARY KEY(version_id,begin,space),
      FOREIGN KEY(version_id,begin) REFERENCES search_chunks ON DELETE CASCADE
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS reusable ON search_vectors(space,input_hash);
    CREATE TABLE IF NOT EXISTS search_budgets(
      scope TEXT PRIMARY KEY, spent INTEGER NOT NULL, ceiling INTEGER NOT NULL CHECK(spent BETWEEN 0 AND ceiling)
    );
    CREATE TABLE IF NOT EXISTS search_deliveries(
      id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, cost INTEGER NOT NULL, capacity INTEGER NOT NULL
    );
  `);
}

const prepared = new WeakMap();
function commands(db) {
  if (!prepared.has(db)) prepared.set(db,{
    drop:db.prepare('DELETE FROM search_content WHERE version_id=?'),
    put:db.prepare('INSERT INTO search_content(version_id,title,statement,aliases,parts,rationale) VALUES(?,?,?,?,?,?)'),
    token:db.prepare('INSERT OR IGNORE INTO search_terms(version_id,term) VALUES(?,?)'),
    chunk:db.prepare('INSERT INTO search_chunks VALUES(?,?,?,?)'),
    aliases:db.prepare(`SELECT a.name, l.name AS alias, f.value, f.unit, f.normalized
      FROM facts f JOIN attributes a ON a.id=f.attribute_id LEFT JOIN aliases l ON l.attribute_id=a.id
      WHERE f.version_id=?`)
  });
  return prepared.get(db);
}

export function removeVersion(db,id) {
  commands(db).drop.run(id);
}

export function passage(title,text,begin,end) {
  const part = text.slice(begin,end);
  const section = [...part.matchAll(/^#{1,6}\s+(.+)$/gm)].map(m=>m[1]).join(' / ');
  const prefix = section || title;
  return prefix && !part.includes(prefix) ? prefix.slice(0,100)+'\n'+part.trimEnd() : part.trimEnd();
}

// Keep paragraph boundaries and UTF-16 offsets. The tokenizer in the worker is
// the authoritative 512-token check including prefix and special tokens.
export function* chunks(text,width=384) {
  for (let begin=0;begin<text.length;) {
    let end = Math.min(begin+width,text.length);
    if (end < text.length) {
      for (const boundary of ['\n\n','\n','. ',' ']) {
        const pos = text.lastIndexOf(boundary,end-boundary.length);
        if (pos > begin+width/2) { end = pos+boundary.length; break; }
      }
      if (/[\uD800-\uDBFF]/.test(text[end-1])) end--;
    }
    yield {begin,end};
    begin = end;
  }
}

export function indexVersion(db,v) {
  const sql = commands(db);
  sql.drop.run(v.id);
  const fields = sql.aliases.all(v.id).flatMap(a=>Object.values(a)).filter(x=>x!=null);
  const attributes = typeof v.attributes === 'string' ? JSON.parse(v.attributes) : v.attributes;
  const aliases = [...Object.keys(attributes ?? {}), ...fields].join(' ');
  const raw = v.subject+' '+v.text+' '+aliases;
  const words = new Set(tokens(raw,false));
  const parts = [...new Set(tokens(raw))].filter(t=>!words.has(t));
  sql.put.run(v.id,v.subject,v.text,aliases,parts.join(' '),v.rationale ?? '');
  // The B-tree only needs unbroken technical identifiers. FTS indexes prose.
  const technical = raw.normalize('NFKC').match(/[\p{L}\p{M}\p{N}_]+(?:[./:#-][\p{L}\p{M}\p{N}_]+)*/gu) ?? [];
  for (const term of new Set([v.subject,...fields.map(String),...technical.filter(t=>/[a-z][A-Z]|[_./:#\d-]|^[A-Z]{2,}$/.test(t))])) {
    if (term.length <= 256) sql.token.run(v.id,term);
  }
  for (const {begin,end} of chunks(v.text)) {
    sql.chunk.run(v.id,begin,end,hash(passage(v.subject,v.text,begin,end)));
  }
}

export function verifySearch(db) {
  db.exec("INSERT INTO search_fts(search_fts,rank) VALUES('integrity-check',1)");
  const {missing} = db.prepare(`SELECT count(*) AS missing FROM versions v LEFT JOIN search_content c ON c.version_id=v.id
    WHERE c.rowid IS NULL OR c.statement<>v.text OR c.title<>v.subject`).get();
  if (missing) throw new Error('Search index requires rebuild');
}

export function rebuildSearch(db) {
  db.exec('SAVEPOINT rebuild_search');
  try {
    // A damaged posting cannot be deleted with the secure-delete trigger.
    // Restore postings from content first, then regenerate the content too.
    db.exec("INSERT INTO search_fts(search_fts) VALUES('rebuild')");
    db.exec('DELETE FROM search_content');
    for (const v of db.prepare('SELECT * FROM versions').iterate()) indexVersion(db,v);
    db.exec("INSERT INTO search_fts(search_fts) VALUES('rebuild')");
    verifySearch(db);
    db.exec('RELEASE rebuild_search');
  } catch (e) {
    db.exec('ROLLBACK TO rebuild_search; RELEASE rebuild_search');
    throw e;
  }
}
