import {normalize,tokens,chunkFields,recordTagSpan} from './memory-chunks.mjs';
import {replacements,trust,walk} from './memory-knowledge.mjs';

const weights = [6,5,4,1], b = [0.35,0,0.5,0.75], k1 = 1.2;
const common = new Set('a an the is are was were do did does can could how what which where why when who in to of by with on and or as at from for this that it its be been has have had'.split(' '));
const history = /\b(old|previous(?:ly)?|earlier (?:version|approach|design|decision)|histor\w+|retired|formerly|before (?:the )?(?:fix|change|migration|update)|original(?:ly)?|first (?:version|implementation|generation)|past)\b|\u0440\u0430\u043d\u044c\u0448\u0435|\u043f\u0440\u0435\u0436\u043d|\u043f\u0440\u0435\u0434\u044b\u0434|\u0438\u0437\u043d\u0430\u0447|\u0441\u0442\u0430\u0440\u043e|\u043f\u0435\u0440\u0432\u043e\u0439|\u0434\u043e \u0438\u0437\u043c\u0435\u043d/iu;
const historicText = /\b(retired|superseded|deprecated|obsolete|previously|formerly|discontinued|abandoned|replaced by)\b|\u0443\u0441\u0442\u0430\u0440\u0435\u0432|\u0437\u0430\u043c\u0435\u043d\u0435\u043d/iu;
const cache = new WeakMap();

function stats(index) {
  if (cache.has(index)) return cache.get(index);
  const df = new Map(), avg = [0,0,0,0], byId = new Map();
  let count = 0;
  for (const s of index.sources) {
    byId.set(s.id,s);
    const seen = new Set();
    for (const chunk of s.chunks) {
      count++;
      chunkFields(s,chunk).forEach((field,i)=>{
        for (const [term,n] of field) { seen.add(term); avg[i]+=n; }
      });
    }
    for (const term of seen) df.set(term,(df.get(term) ?? 0)+1);
  }
  const value = {df,byId,avg:avg.map(n=>n/count || 1)};
  cache.set(index,value);
  return value;
}

function lexical(s,chunk,terms,phrase,statistics) {
  const tf = new Map();
  let bodyHits = 0;
  chunkFields(s,chunk).forEach((field,i)=>{
    const length = field.reduce((n,p)=>n+p[1],0);
    const factor = weights[i]/(1-b[i]+b[i]*length/statistics.avg[i]);
    for (const [term,f] of field) {
      if (!terms.has(term)) continue;
      tf.set(term,(tf.get(term) ?? 0)+f*factor);
      if (i===3) bodyHits++;
    }
  });
  let score = 0;
  for (const [term,f] of tf) {
    const n = statistics.df.get(term), N = statistics.byId.size;
    score += terms.get(term)*Math.log1p((N-n+0.5)/(n+0.5))*f*(1+k1)/(k1+f);
  }
  if (!score) return {score:0,exact:0,bodyHits:0};
  const text = s.text.slice(chunk.from,chunk.to);
  const matches = t => /\s/u.test(phrase) ? normalize(t).includes(phrase) : tokens(t,false).includes(phrase);
  const exact = matches(text) ? 2 : [s.title,...s.tags,s.summary].some(matches) ? 1 : 0;
  return {score,exact,bodyHits};
}

const tie = (a,b) => b.s.date.localeCompare(a.s.date) || a.s.id.localeCompare(b.s.id);
const lexicalOrder = (a,b) => b.exact-a.exact || b.score-a.score || b.bodyHits-a.bodyHits || a.i-b.i;
const semanticOrder = (a,b) => b.cosine-a.cosine || a.i-b.i;
const top = (a,order) => a.reduce((winner,x)=>!winner || order(x,winner)<0 ? x : winner,null);
function positions(rows,order,depth) {
  rows.sort((a,b)=>order(a.best,b.best) || tie(a,b));
  return new Map(rows.slice(0,depth).map((r,i)=>[r.s.id,{rank:i+1,hit:r.best}]));
}
export function rrf(lexicalRank,vectorRank,k=12,weight=1) {
  return (lexicalRank ? 1/(k+lexicalRank) : 0)+(vectorRank ? weight/(k+vectorRank) : 0);
}
export function intent(query) {
  const original = tokens(query,false);
  const terms = new Map(tokens(query).map(x=>[x,0.45]));
  for (const x of original) terms.set(x,1);
  if (original.some(t=>!common.has(t))) for (const token of common) terms.delete(token);
  const phrase = normalize(query).trim();
  return {terms,phrase,historical:history.test(phrase),symbol:original.length===1 && /[a-z][A-Z]|[_:/.-]|\d/u.test(query)};
}

function citation(s,c,stale) {
  return {start:c.start,end:c.end,section:c.section,field:c.field,from:c.from,to:c.to,
    quote:s.text.slice(c.from,c.to),stale};
}

function adjust(r,index,historical) {
  const {s} = r, graph = index.graph, next = replacements(graph,s.id);
  const active = next.ids.filter(id=>{
    const other = stats(index).byId.get(id);
    return other?.outcome === 'completed' && other.verification !== 'not-checked';
  });
  const uncertain = next.cycle || active.some(id=>replacements(graph,id).cycle);
  const retired = active.length && !uncertain;
  const old = historicText.test(s.text.slice(r.best.chunk.from,r.best.chunk.to));
  const evidence = trust(s);
  const verified = evidence==='independent' && graph[s.id].some(e=>e.direction==='out' && e.type==='report' && e.to);
  const confidence = verified ? 1.06 : evidence==='self' ? 1.015
    : ['blocked','partial'].includes(evidence) ? 0.88 : 1;
  const version = retired ? (historical?1.55:0.38) : old ? (historical?1.38:0.68) : 1;
  r.adjustment = {confidence,version,evidence,uncertain,replacements:next.ids};
  r.score *= confidence*version;
}

function expand(ranked,index,all) {
  const extra = new Map();
  for (const seed of ranked.slice(0,3)) {
    for (const neighbor of walk(index.graph,seed.s.id)) {
      if (neighbor.path.some(e=>e.type==='supersedes')) continue;
      if (neighbor.path.slice(0,-1).some(e=>index.graph[e.to].length>8)) continue;
      const degree = index.graph[neighbor.id].length;
      const factor = neighbor.path.some(e=>['source','report'].includes(e.type)) ? 0.72 : 0.40;
      // An exact symbol can anchor a bounded chain of explicit report citations.
      // Shared reports still get a degree penalty. Do not follow reverse links as proof.
      const evidence = seed.pinned && neighbor.path.every(e=>e.direction==='out') &&
        all.get(neighbor.id)?.s.kind==='report';
      const score = evidence
        ? seed.score * (neighbor.path.length===1 ? 0.96 : 0.90) / Math.sqrt(Math.max(1,degree/10))
        : seed.score * factor / neighbor.path.length / Math.sqrt(Math.max(1,degree/3));
      const prior = extra.get(neighbor.id);
      if (!prior || score>prior.score) extra.set(neighbor.id,{score,path:neighbor.path});
    }
  }
  const existing = new Set(ranked.map(r=>r.s.id));
  for (const [id,edge] of extra) {
    const r = all.get(id);
    if (!r) continue;
    if (!existing.has(id)) { r.pinned=0; ranked.push(r); }
    r.score = Math.max(r.score,edge.score)+Math.min(r.score,edge.score)*0.1;
    r.via = edge.path;
  }
}

// The topic view routes a match back only to evidence whose own text matched.
function projectFacts(ranked,index,terms) {
  const rows = new Map(ranked.map(r=>[r.s.id,r]));
  for (const {topic,facts} of index.topics) for (const fact of facts) {
    if (!tokens(fact.text).some(t=>terms.has(t))) continue;
    for (const e of fact.evidence) {
      const row = rows.get(e.id);
      if (!row || row.topic || !row.lexical) continue;
      row.topic = {topic,field:e.field};
      row.score *= 1.025;
    }
  }
}

export function searchRanked(index,query,limit=8,options={}) {
  const {terms,phrase,historical,symbol} = intent(query);
  if (!terms.size) return [];
  const {stage='L',cosines,explain=false,stale=new Set(),k=12,weight=1.35} = options;
  const statistics = stats(index), all = new Map(), words = [], vectors = [];
  let offset = 0;
  for (const s of index.sources) {
    const hits = s.chunks.map((chunk,i)=>{
      const cosine = cosines?.[offset++];
      return {i,chunk,cosine,...(stage==='V'?{score:0,exact:0}:lexical(s,chunk,terms,phrase,statistics))};
    });
    const best = top(hits,lexicalOrder);
    all.set(s.id,{s,hits,best,score:0});
    if (best.score>0) words.push({s,best});
    if (cosines) vectors.push({s,best:top(hits,semanticOrder)});
  }
  if (cosines && (offset!==cosines.length || !cosines.every(Number.isFinite))) throw new Error('Invalid vector scores');
  const depth = Math.max(32,limit);
  const lex = positions(words,lexicalOrder,depth), vec = positions(vectors,semanticOrder,depth);
  const ranked = [];
  const sort = (a,b)=>b.pinned-a.pinned || b.score-a.score || tie(a,b);
  for (const [id,r] of all) {
    const l=lex.get(id), v=vec.get(id);
    if (!l && !v) continue;
    r.lexical=l?.rank;
    r.vector=v?.rank;
    r.pinned=Number(symbol && l?.hit.exact>0);
    r.score=rrf(l?.rank,v?.rank,k,weight);
    if (v && (!l || (!l.hit.exact && weight/(k+v.rank)>1/(k+l.rank)))) r.best=v.hit;
    if (['E','F','G','L'].includes(stage)) adjust(r,index,options.history || historical);
    ranked.push(r);
  }
  ranked.sort(sort);
  if (['F','G','L'].includes(stage)) expand(ranked,index,all);
  if (['G','L'].includes(stage)) projectFacts(ranked,index,terms);
  return ranked.sort(sort).slice(0,limit).map(r=>{
    const {s,best} = r;
    const outdated = stale.has(s.path);
    const tag = s.kind==='record' && r.lexical && !best.bodyHits && r.hits.every(h=>!h.bodyHits)
      ? recordTagSpan(s,terms,phrase) : null;
    const cite = citation(s,tag || best.chunk,outdated);
    return {id:s.id,path:s.path,kind:s.kind,title:s.title,date:s.date,excerpt: cite.quote.slice(0,300),
      verification:s.verification,outcome:s.outcome,report:s.pipeline?.report ?? null,verdict:s.pipeline?.verdict ?? null,
      supersedes:s.supersedes,supersededBy:index.graph[s.id].filter(e=>e.type==='supersedes' && e.direction==='in').map(e=>e.to),
      score:r.score,exact:Number(best.exact>0),citation: cite,openQuestions:s.openQuestions,
      additional:r.hits.filter(h=>h!==best && (h.score>0 || r.vector)).sort(r.vector ? semanticOrder : lexicalOrder)
        .slice(0,3).map(h=>citation(s,h.chunk,outdated)),
      via:r.via,topic:r.topic,decision:r.adjustment,
      ...(explain ? {ranks:{lexical:r.lexical??null,vector:r.vector??null,k,weight,
        lexicalContribution:rrf(r.lexical,null,k),vectorContribution:rrf(null,r.vector,k,weight),
        bm25:lex.get(s.id)?.hit.score??0,cosine:vec.get(s.id)?.hit.cosine??null}} : {})};
  });
}
