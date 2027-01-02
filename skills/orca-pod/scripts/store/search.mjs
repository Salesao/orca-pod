import {tokens} from '../memory-chunks.mjs';
import {intent,rrf} from '../memory-rank.mjs';
import {normalize,atRegistryCut} from './attributes.mjs';
import {indexVersion} from './search-index.mjs';
import {visibility,hydrate} from './knowledge.mjs';
import {profiles} from './search-profiles.mjs';
import {ByteCache,clearQueries,keyFor} from './search-queue.mjs';
import {stamp,checkStamp,local,semantic,assetStamp} from './search-vector.mjs';
import {graphPaths} from './search-graph.mjs';
import {deliver} from './search-budget.mjs';
import {classify,selectAdaptive} from './adaptive.mjs';
export {initializeSearch,indexVersion,removeVersion,rebuildSearch,verifySearch} from './search-index.mjs';
export {profiles} from './search-profiles.mjs';
export {reindex} from './search-vector.mjs';
export {closeSearch} from './search-queue.mjs';
export {updateGraph} from './search-graph.mjs';

const caches = new WeakMap();
const config = {k:12,vector:1.35,depth:40,former:0.68,historical:1.38};
const past = /\b(retired|superseded|deprecated|obsolete|previously|formerly|discontinued|abandoned|replaced by)\b|устарев|заменен/iu; // ru-fixture
// These cues are for competing prose with an identical subject. They never
// change temporal visibility, evidence, applicability, or confidence.
const currentQuestion = /\b(?:current|currently|now|today|latest)\b|сейчас|сегодня|текущ|действующ|актуальн/iu; // ru-fixture
const presentText = /\b(?:now|currently|today|as of today)\b|сейчас|сегодня|теперь|в настоящее время/iu; // ru-fixture
const formerText = /(?:^|[.!?\n])\s*(?:earlier|prior|former|previous|original)\b|раньше|прежде/iu; // ru-fixture
const common = new Set('и или как какой какая где из на в по ли уже что для еще чем когда во за это при чтобы сколько после'.split(' ')); // ru-fixture
const canonical = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
const terms = text => [...intent(text).terms.keys()].filter(t=>!common.has(t));
const fields = vals => vals.map(()=>'?').join(',');
// Use publication order for equal channel scores. A fresh import assigns
// new UUIDs. Keep each channel's stable row ID as an ordering key and
// resolve remaining RRF ties by the durable version ID.

export function invalidateSearch(db) {
  caches.delete(db);
  clearQueries();
}

function request(q) {
  const value = q.value ?? q.id ?? '';
  if (typeof value !== 'string' || value.length>16384) throw new Error('Invalid memory query');
  const limit = q.limit ?? 8;
  if (!Number.isSafeInteger(limit) || limit<1 || limit>100) throw new Error('Invalid result limit');
  if (q.detail && !['ids','overview','card','verification','adaptive'].includes(q.detail)) throw new Error('Invalid detail');
  const normalized = value.trim();
  const parts = normalized.split(/\s+(?:and|и)\s+|[,;]/iu).filter(t=>terms(t).length); // ru-fixture
  const conditions = q.conditions ?? (q.command==='search' && parts.length>1 ? parts : []);
  if (!Array.isArray(conditions) || conditions.length>16 ||
      conditions.some(c=>typeof c!=='string' || c.length>1024 || !c.trim())) throw new Error('Invalid query conditions');
  const parsed={...q,limit,value:normalized,conditions,history:q.history ?? false,candidates:q.candidates ?? q.proposals};
  return q.detail==='adaptive'?classify(parsed):parsed;
}

function direct(db,view,value,limit) {
  return db.prepare(`SELECT v.id FROM versions v WHERE (v.id=? OR v.knowledge_id=?) AND (${view.sql})
    ORDER BY v.event DESC,v.rowid LIMIT ?`).all(value,value,...view.params,limit);
}

function exact(db,view,value,limit,attrs) {
  const queries = [];
  if (value) {
    queries.push(['search_terms t','t.term=?',[value.normalize('NFKC')]]);
    queries.push(['facts t JOIN aliases l ON t.attribute_id=l.attribute_id','l.name=?',[canonical(value)]]);
  }
  if (attrs) {
    for (const [id,{normalized}] of Object.entries(normalize(db,attrs))) {
      queries.push(['facts t','t.attribute_id=? AND t.normalized=?',[id,typeof normalized==='boolean'?Number(normalized):normalized]]);
    }
  }
  const hits = new Set();
  for (const [source,where,args] of queries) {
    const rows = db.prepare(`SELECT v.id FROM ${source} JOIN versions v ON v.id=t.version_id
      WHERE ${where} AND (${view.sql}) ORDER BY v.event DESC,v.rowid LIMIT ?`).all(...args,...view.params,limit);
    for (const row of rows) hits.add(row.id);
  }
  return [...hits];
}

function lexical(db,view,query,depth) {
  const words = terms(query).slice(0,64);
  if (!words.length) return [];
  // Quote each token, including technical syntax. The user cannot supply
  // operators, column names or a MATCH expression.
  const match = words.map(w=>'"'+w.replaceAll('"','""')+'"').join(' OR ');
  return db.prepare(`SELECT v.id, bm25(search_fts,5,1,6,1.5,0.5) AS bm25
    FROM search_fts JOIN search_content c ON c.rowid=search_fts.rowid JOIN versions v ON v.id=c.version_id
    WHERE search_fts MATCH ? AND (${view.sql}) ORDER BY bm25,v.rowid LIMIT ?`).all(match,...view.params,depth);
}

function neighbors(db,ctx,q,view,seeds,depth) {
  const visited = new Map(seeds.map(id=>[id,null]));
  const until = performance.now()+20;
  const n = Math.min(ctx.snapshot ?? Number.MAX_SAFE_INTEGER,q.knownAt ?? Number.MAX_SAFE_INTEGER);
  const links = db.prepare(`SELECT v.id,l.type FROM links l JOIN versions v ON v.id=CASE WHEN l.src=? THEN l.dst ELSE l.src END
    WHERE (l.src=? OR l.dst=?) AND l.event<=? AND (${view.sql}) ORDER BY l.type,v.rowid LIMIT 24`);
  let level = seeds;
  for (let i=0;i<depth && level.length && visited.size<48;i++) {
    const next = [];
    for (const id of level) {
      if (performance.now()>until) break;
      for (const row of links.all(id,id,id,n,...view.params)) {
        if (visited.has(row.id)) continue;
        visited.set(row.id,{from:id,type:row.type,depth:i+1});
        next.push(row.id);
      }
    }
    level = next;
  }
  for (const seed of seeds) visited.delete(seed);
  return visited;
}

function basic(db,ctx,q,d) {
  if(q.command==='search' && (ctx.snapshot!=null || q.knownAt!=null)) {
    const snapshot=Math.min(ctx.snapshot??Number.MAX_SAFE_INTEGER,q.knownAt??Number.MAX_SAFE_INTEGER);
    if(!Number.isSafeInteger(snapshot)||snapshot<0) throw Error('Invalid event snapshot');
    return atRegistryCut(db,{...ctx,snapshot},()=>lookup(db,ctx,q,d),indexVersion);
  }
  return lookup(db,ctx,q,d);
}

function lookup(db,ctx,q,d) {
  const view = visibility(db,ctx,q);
  const depth = Math.max(q.limit*2,config.depth);
  const rows = new Map();
  function include(id,info) {
    if (!rows.has(id)) rows.set(id,{id,covered:[]});
    Object.assign(rows.get(id),info);
    return rows.get(id);
  }
  if (['context','topics','recent'].includes(q.command)) {
    if(q.command==='context' && q.detail==='adaptive') return rows;
    const order = q.command==='context' ? 'k.pinned DESC,(k.retention=\'PERMANENT\') DESC,' : '';
    const list = db.prepare(`SELECT v.id FROM versions v JOIN knowledge k ON v.knowledge_id=k.id
      WHERE ${view.sql} ORDER BY ${order}v.event DESC,v.rowid LIMIT ?`).all(...view.params,depth);
    for (const [i,row] of list.entries()) include(row.id,{lexical:i+1});
    return rows;
  }
  const target = direct(db,view,q.value,depth);
  if (q.command==='links') {
    for (const [id,via] of neighbors(db,ctx,q,view,target.map(r=>r.id),2)) include(id,{via});
    return rows;
  }
  for (const [i,row] of target.entries()) include(row.id,{direct:true,lexical:i+1});
  if (q.command==='show') return rows;
  const hits = exact(db,view,q.value,depth,q.attributes);
  for (const id of hits) include(id,{exact:true});
  if(q.detail==='adaptive' && q.work==='precise') return rows;
  if (!target.length) {
    const words = lexical(db,view,q.value,depth);
    for (const [i,row] of words.entries()) include(row.id,{lexical:i+1,bm25:row.bm25});
  }
  for (const [i,condition] of q.conditions.entries()) {
    const ids = direct(db,view,condition,depth).map(r=>r.id);
    ids.push(...exact(db,view,condition,depth));
    const list = lexical(db,view,condition,depth);
    for (const row of list) {
      const match = db.prepare('SELECT * FROM search_content WHERE version_id=?').get(row.id);
      const seen = new Set(tokens([match.title,match.statement,match.aliases,match.parts].join(' ')));
      if (terms(condition).every(t=>seen.has(t))) ids.push(row.id);
    }
    for (const id of new Set(ids)) include(id,{}).covered.push(i);
  }
  if (q.symbol && typeof q.symbol==='string' && !q.history && q.knownAt==null && q.at==null) {
    const paths = graphPaths(ctx,q.symbol,d);
    if (paths.length) {
      const definitions=paths.filter(p=>p.direct).map(p=>p.path);
      const hits = db.prepare(`SELECT v.id, max(e.path IN (SELECT value FROM json_each(?))) AS symbolHit
        FROM evidence e JOIN support s ON s.evidence_id=e.id
        JOIN versions v ON v.id=s.version_id WHERE e.tree_id=? AND e.path IN (${fields(paths)}) AND e.available=1
        AND s.event<=? AND (${view.sql}) GROUP BY v.id ORDER BY symbolHit DESC,v.rowid LIMIT ?`)
        .all(JSON.stringify(definitions),ctx.treeId,...paths.map(p=>p.path),
          Math.min(ctx.snapshot ?? Infinity,q.knownAt ?? Number.MAX_SAFE_INTEGER),...view.params,depth);
      for (const row of hits) include(row.id,{graph:true,symbolHit:!!row.symbolHit});
    }
  }
  return rows;
}

function merge(db,ctx,q,rows,vectors) {
  for (const [i,vector] of vectors.entries()) {
    const row = rows.get(vector.id) ?? {id:vector.id,covered:[]};
    rows.set(vector.id,{...row,vector:i+1,cosine:vector.cosine,begin:vector.begin,end:vector.end});
  }
  const list = [...rows.values()];
  // Imported prose may describe an obsolete implementation while its
  // document remains visible. This hint affects retrieval order only.
  const history = q.history || intent(q.value).historical;
  const old = new Set(),current=new Set();
  const asksCurrent=!history && !q.conditions.length && currentQuestion.test(q.value);
  if (q.command==='search' && list.length) {
    const docs=db.prepare('SELECT id,subject,substr(text,1,512) AS text FROM versions WHERE id IN ('+
      fields(list)+')').all(...list.map(r=>r.id));
    const subjects=new Map();
    if(asksCurrent) for(const {subject} of docs) subjects.set(subject,(subjects.get(subject)??0)+1);
    for(const {id,subject,text} of docs) {
      const competing=subjects.get(subject)>1;
      if(past.test(text) || competing && formerText.test(text)) old.add(id);
      else if(competing && presentText.test(text)) current.add(id);
    }
  }
  for (const item of list) {
    item.fusion = rrf(item.lexical,item.vector,config.k,config.vector);
    item.priority = item.fusion * (old.has(item.id) ? history ? config.historical : config.former
      : current.has(item.id) ? config.historical : 1);
  }
  list.sort((a,b)=>Number(!!b.direct)-Number(!!a.direct) || Number(!!b.exact)-Number(!!a.exact) || b.priority-a.priority || (a.lexical??Infinity)-(b.lexical??Infinity) || a.id.localeCompare(b.id));
  const pending = new Set(q.conditions.map((_,i)=>i));
  const chosen = [];
  for (const row of list) {
    if (row.covered.some(i=>pending.has(i))) {
      for (const i of row.covered) pending.delete(i);
      chosen.push(row);
    }
  }
  const ranked = [...new Set([...chosen,...list])];
  if (q.command==='search' && !(q.detail==='adaptive' && q.work==='precise')) {
    const via = neighbors(db,ctx,q,visibility(db,ctx,q),ranked.slice(0,3).map(r=>r.id),1);
    for (const [id,path] of via) {
      if (rows.has(id)) rows.get(id).via=path;
      else ranked.push({id,covered:[],via:path});
    }
  }
  return ranked;
}

function cacheFor(db,ctx,q,expected,limits) {
  const signature = keyFor([ctx.projectId,ctx.treeId,ctx.branch,ctx.revision,ctx.snapshot,ctx.session,ctx.task,
    ctx.agent,ctx.role,ctx.changesOnly,ctx.mode,ctx.setting,expected,config,q]);
  const cache = caches.get(db) ?? new ByteCache();
  cache.resize(limits.cacheMiB*786432);
  caches.set(db,cache);
  return {cache,signature};
}

// A row cap can hide the same mandatory cards as the byte cap in pack().
// Probe only the bounded tail of ranked IDs. Hydrate potential gaps with
// the normal scope and snapshot checks before reporting any omission.
function requiredOutsideLimit(db,ctx,q,tail) {
  const historical=ctx.snapshot!=null || q.knownAt!=null;
  const flagged=db.prepare(`SELECT v.id FROM json_each(?) j
    JOIN versions v ON v.id=j.value JOIN knowledge k ON k.id=v.knowledge_id
    WHERE k.pinned OR k.retention='PERMANENT'
      OR (? AND EXISTS (SELECT 1 FROM policy_history p WHERE p.knowledge_id=k.id
        AND (p.pinned OR p.retention='PERMANENT')))
      OR EXISTS (SELECT 1 FROM applicability a WHERE a.version_id=v.id
        AND (a.until IS NULL OR ?) AND (instr(a.flags,'NEEDS_REVIEW') OR instr(a.flags,'DISPUTED')))`)
    .all(JSON.stringify(tail.map(row=>row.id)),+historical,+historical);
  const ids=new Set(flagged.map(row=>row.id));
  for(const rank of tail) {
    if(!rank.direct && !rank.exact && !ids.has(rank.id) && !ctx.stale?.has(rank.id)) continue;
    const v=hydrate(db,ctx,q,rank.id);
    if(v && (rank.direct || rank.exact || v.pinned || v.retention==='PERMANENT' ||
      v.flags.includes('NEEDS_REVIEW') || v.flags.includes('DISPUTED'))) return true;
  }
  return false;
}

export async function search(db,ctx,input) {
  ctx.check?.();
  const q = request(input);
  const expected = stamp(db);
  const {customContext:budget,customResources:limits} = profiles(ctx.profiles);
  const d = {selection:ctx.mode,mode:'basic',encoded:0};
  const {cache,signature} = cacheFor(db,ctx,q,expected,limits);
  const saved = !q.symbol && cache.get(signature);
  let rows;
  if (saved && (!saved.assets || saved.assets===assetStamp())) {
    rows = saved.rows;
    Object.assign(d,saved.diagnostics,{cache:true,encoded:0});
  } else {
    let found = basic(db,ctx,q,d);
    let vectors = [], assets;
    const exacts = [...found.values()].filter(r=>r.direct || r.exact);
    const sufficient = exacts.length===1 && !q.conditions.length &&
      (exacts[0].direct || intent(q.value).symbol) && !q.independent && !q.history;
    if(q.detail==='adaptive' && q.work==='precise') {
      d.skipped=true;
      d.route='guards';
    } else if (q.command==='search' && local(ctx,q) && terms(q.value).length) {
      if (sufficient && q.vector!=='always') {
        d.skipped=true;
        d.reason='Unique exact identifier';
      } else {
        d.route=q.vector==='always'?'forced':q.conditions.length?'compound':exacts.length>1?'ambiguous':'semantic';
        try {
          ({best:vectors,assets}=await semantic(db,ctx,q,d,expected,limits,Math.max(config.depth,q.limit*2)));
          checkStamp(db,ctx,expected);
          d.mode='local';
        } catch (e) {
          ctx.check?.();
          if (e.message==='STALE_GENERATION' || ctx.signal?.aborted) throw e;
          d.reason=e.message;
          d.partial=true;
          vectors=[];
          found=basic(db,ctx,q,d);
        }
      }
    }
    if(q.symbol && d.graph==='structural' && d.mode==='local') found=basic(db,ctx,q,d);
    rows = merge(db,ctx,q,found,vectors);
    if (!q.symbol && !d.partial && !d.unprocessedFrom) {
      const {selection,mode,reason,skipped,device,route,vectors:count,chunks} = d;
      cache.set(signature,{rows,assets,diagnostics:{selection,mode,reason,skipped,device,route,vectors:count,chunks}});
    }
  }
  ctx.check?.();
  if (stamp(db).generation!==ctx.generation) throw new Error('STALE_GENERATION');
  // Cache only ranks. Recheck visibility, deletion and provenance even when
  // no model call or FTS lookup was needed. No cache stores a rendered answer.
  if(q.detail==='adaptive') return deliver(db,ctx,q,selectAdaptive(db,ctx,q,rows,d,limits),d,budget);
  const entries = [];
  const seen = new Set();
  for (const [i,rank] of rows.entries()) {
    if (seen.has(rank.id)) continue;
    const v = hydrate(db,ctx,q,rank.id);
    if (!v) continue;
    if (q.command==='topics' && entries.some(e=>e.v.subject===v.subject)) continue;
    seen.add(rank.id);
    const {id,covered,...ranks} = rank;
    entries.push({v,ranks,covered});
    if (entries.length >= q.limit) {
      if (i+1<rows.length && requiredOutsideLimit(db,ctx,q,rows.slice(i+1))) {
        d.partial=true;
        d.reason ??= 'REQUIRED_RESULT_LIMIT';
      }
      break;
    }
  }
  return deliver(db,ctx,q,entries,d,budget);
}
