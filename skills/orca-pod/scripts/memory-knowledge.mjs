import path from 'node:path';
import { normalize } from './memory-chunks.mjs';

const memory = '.orca-pod/memory/';
const canonical = s => normalize(s).replace(/\s+/gu,' ').trim();
export const knowledgeVersion = 3;

// Only join against the inventoried corpus. A link is never a request to read a file.
export function buildKnowledge(sources) {
  const paths = new Map(sources.map(s=>[s.path,s.id]));
  const ids = new Set(paths.values());
  const adrs = new Map(sources.filter(s=>s.path.startsWith(memory+'deltas/'))
    .map(s=>['ADR-'+path.basename(s.path).split('-')[0],s.id]));
  const graph = Object.create(null);
  const claims = [];
  const checked = new Set();
  for (const s of sources) graph[s.id] = [];
  for (const s of sources) {
    const link = (to, type, reference) => {
      if (s.id === to) return;
      const target = ids.has(to) ? to : null;
      if (graph[s.id].some(e=>e.to===target && e.type===type && e.reference===reference)) return;
      const edge = {from:s.id, to:target, type, direction:'out', reference};
      graph[s.id].push(edge);
      if (target) graph[target].push({...edge,from:target,to:s.id,direction:'in'});
    };
    const relative = (file, type, base = '') => {
      if (typeof file !== 'string' || /^(?:[a-z]+:|[/\\])|\\/i.test(file)) return;
      const name = path.posix.join(base,file);
      if (name.startsWith('../')) return;
      link(paths.get(name),type,name);
    };
    for (const old of s.supersedes) link('record:'+old,'supersedes',old);
    if (s.pipeline?.report) relative(s.pipeline.report,'report');
    if (s.kind === 'record') {
      const record = JSON.parse(s.text);
      if (s.outcome === 'completed' && ['self-checked','reviewed'].includes(s.verification)) checked.add(s.id);
      s.openQuestions = [];
      record.items.forEach((item,i)=>{
        const field = 'items['+i+'].text';
        for (const ref of item.sources) if (ref.kind === 'file') relative(ref.path,'source');
        if (item.kind === 'open-question') s.openQuestions.push({field,text:item.text});
        else if (checked.has(s.id) && item.basis !== 'inferred' && item.sources.length) {
          claims.push({s,field,item});
        }
      });
      continue;
    }
    const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(s.text)?.[1];
    if (header) {
      const raw = /^related: (\[.*\])$/m.exec(header)?.[1];
      if (raw) {
        try {
          const values = JSON.parse(raw);
          if (Array.isArray(values)) for (const file of values) relative(file,'related',memory);
        } catch { /* The structural linter reports malformed frontmatter. */ }
      }
    }
    for (const m of s.text.matchAll(/\[[^\]\n]*\]\(([^)#?\s]+\.md)(?:#[^)]*)?\)/gi)) {
      relative(m[1],'markdown',path.posix.dirname(s.path));
    }
    for (const [adr] of s.text.matchAll(/\bADR-\d{4,}\b/g)) link(adrs.get(adr),'adr',adr);
  }
  return {graph,...consolidate(claims,graph,checked)};
}

export function walk(graph, id, depth = 2, width = 8) {
  const seen = new Set([id]), out = [], queue = [{id,path:[]}];
  while (queue.length && out.length < 24) {
    const step = queue.shift();
    if (step.path.length >= Math.min(depth,3)) continue;
    const neighbors = (graph[step.id] ?? []).filter(e=>e.to && !seen.has(e.to))
      .sort((a,b)=>b.direction.localeCompare(a.direction) || a.to.localeCompare(b.to));
    for (const edge of neighbors.slice(0, Math.min(width,12))) {
      if (seen.has(edge.to) || out.length >= 24) continue;
      seen.add(edge.to);
      const next = {id:edge.to,path:[...step.path,edge]};
      queue.push(next);
      out.push(next);
    }
  }
  return out;
}

// Handle branches and cycles without recursion. In a cycle there is no unique winner.
export function replacements(graph,id,direction='in') {
  const queue = [id], seen = new Set(queue);
  let cycle = false;
  for (const node of queue) {
    for (const e of graph[node] ?? []) {
      if (!e.to || e.type !== 'supersedes' || e.direction !== direction) continue;
      if (e.to === id) cycle = true;
      if (!seen.has(e.to)) { queue.push(e.to); seen.add(e.to); }
    }
  }
  return {ids:queue.slice(1),cycle};
}

export function trust(s) {
  if (s.outcome === 'partial' || s.outcome === 'blocked') return s.outcome;
  if (s.verification === 'reviewed' && ['APPROVED','FINAL_APPROVED'].includes(s.pipeline?.verdict) &&
      s.pipeline.report && s.outcome === 'completed') return 'independent';
  if (s.verification === 'self-checked' || s.pipeline?.verdict === 'SELF_VERIFIED') return 'self';
  return 'unknown';
}

// Conservative comparison: scalar assertions under the same explicit platform and version.
// A tag may supply scope, e.g. ["network", "android", "v2"]. Free prose stays evidence.
function scalar(text, tags) {
  const value = canonical(text);
  const context = value+' '+tags.map(canonical).join(' ');
  const platforms = new Set(context.match(/\b(?:android|ios|web|macos|windows|linux)\b/g));
  const versions = new Set(context.match(/\bv\d+(?:\.\d+)*\b/g));
  if (platforms.size !== 1 || versions.size !== 1) return;
  const scope = [...platforms][0], version = [...versions][0];
  const clean = value.replace(/\b(?:android|ios|web|macos|windows|linux|v\d+(?:\.\d+)*)\b/g,' ')
    .replace(/^[\s,:;.-]+|[\s,;.]+$/g,'').trim();
  const match = /^([\p{L}\p{N}_. -]+?)\s*(?:=|:|\bis\b)\s*(\d+(?:\.\d+)?|true|false|on|off)\s*(ms|s|mb|mib|kb|%)?$/u.exec(clean);
  if (!match) return;
  const [,key,n,unit=''] = match;
  const numeric = Number.isFinite(Number(n));
  const quantity = numeric ? Number(n)*(unit==='s'?1000:1) : n;
  return {scope,version,subject:canonical(key),value:quantity,unit:unit==='s'?'ms':unit};
}

function consolidate(claims,graph,checked) {
  // Some projects prefix every record with a shared project tag. Subdivide
  // that group only when the second tag actually distinguishes subjects.
  const subjects = new Map(), labels = new Map();
  for (const {s} of claims) {
    if (labels.has(s.id)) continue;
    const primary = canonical(s.tags[0] || s.title);
    const next = canonical(s.tags[1]);
    const scope = /^(?:android|ios|web|macos|windows|linux|v\d+(?:\.\d+)*)$/.test(next);
    const subject = next && next!==primary && !scope ? next : '';
    labels.set(s.id,{primary,subject});
    if (!subject) continue;
    if (!subjects.has(primary)) subjects.set(primary,new Set());
    subjects.get(primary).add(subject);
  }
  const cycles = new Map(), retired = new Map();
  function superseded(id) {
    if (!retired.has(id)) {
      const next = replacements(graph,id);
      cycles.set(id,next.cycle);
      const active = next.ids.filter(other=>checked.has(other));
      const uncertain = next.cycle || active.some(other=>{
        if (!cycles.has(other)) cycles.set(other,replacements(graph,other).cycle);
        return cycles.get(other);
      });
      retired.set(id,active.length > 0 && !uncertain);
    }
    return retired.get(id);
  }
  const grouped = new Map(), values = new Map(), conflicts = [];
  for (const {s,field,item} of claims) {
    const {primary,subject:label} = labels.get(s.id);
    const topic = label && subjects.get(primary).size>1 ? primary+' / '+label : primary;
    if (!grouped.has(topic)) grouped.set(topic,new Map());
    const facts = grouped.get(topic);
    const assertion = scalar(item.text,s.tags);
    const key = JSON.stringify([canonical(item.text),assertion?.scope,assertion?.version]);
    if (!facts.has(key)) facts.set(key,{text:item.text,evidence:[]});
    const evidence = {id:s.id,field,date:s.date,verification:s.verification,trust:trust(s),
      basis:item.basis,sources:item.sources};
    facts.get(key).evidence.push(evidence);
    // Keep a fact active until a completed, checked successor replaces it.
    // The full chain remains visible even when intermediate work was blocked.
    if (!assertion || superseded(s.id)) continue;
    const {scope,version,subject,value,unit} = assertion;
    const bucket = JSON.stringify([topic,scope,version,subject,unit]);
    if (!values.has(bucket)) values.set(bucket,[]);
    const rows = values.get(bucket);
    const right = {...evidence,value,unit};
    if (rows.some(row=>row.id===right.id && row.value===value)) continue;
    for (const left of rows) {
      if (value !== left.value && left.id !== right.id) conflicts.push({topic,scope,version,subject,left,right,
        reason:'Different scalar values in the same scope and version. Candidate only, verify both sources.'});
    }
    rows.push(right);
  }
  return {topics:[...grouped].map(([topic,facts])=>({topic,facts:[...facts.values()]})),conflicts};
}
