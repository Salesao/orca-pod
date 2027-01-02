import {randomUUID} from 'node:crypto';
import {keyFor} from './search-queue.mjs';
import {adaptiveCard} from './adaptive.mjs';
import {issue} from './utility.mjs';

// A byte per token is an upper estimate for byte-fallback tokenizers.
// Count the serialized envelope and reserve space for transport fields.
// Reserve the same space for a cache hit as for an uncached response.
// Otherwise a repeat can silently lose the last ID at a packet boundary.
const size = value => Buffer.byteLength(JSON.stringify(value))+112+
  (value.diagnostics && value.diagnostics.cache===undefined ? 13 : 0);

function view(v,detail,ranks) {
  const {id,knowledge_id,subject,kind,text,scope,state,flags,applicable} = v;
  const ids = {id,knowledge_id};
  if (detail==='ids') return {...ids,ranks};
  const overview = {...ids,subject,kind,scope,state,flags,applicable,text,ranks};
  if (detail==='overview') return overview;
  if (detail==='verification') return {...v,ranks};
  const evidence = v.evidence.map(({source,path,method,revision,available}) =>
    ({source,path,method,revision,available}));
  return {...overview,previous:v.previous,valid_from:v.valid_from,valid_to:v.valid_to,
    attributes:v.attributes,rationale:v.rationale,score:v.score,reason:v.reason,evidence,disputes:v.disputes};
}

// Page only a single explicitly requested version. Preserve all provenance
// and dispute metadata. Never truncate the snippets used for search ranking.
function pageText(answer,card,offset,capacity) {
  const chars=Array.from(card.text);
  if (offset>chars.length) throw Error('Invalid offset');
  const start=offset;
  card.offset=offset;
  card.nextOffset=null;
  card.text=chars.slice(start).join('');
  if (size(answer)<=capacity) return start>0;
  if (start===chars.length) return false;
  let low=0,high=Math.min(chars.length-start-1,capacity);
  while (low<high) {
    const n=Math.ceil((low+high)/2);
    card.text=chars.slice(start,start+n).join('');
    card.nextOffset=start+n;
    if (size(answer)<=capacity) low=n;
    else high=n-1;
  }
  // An empty page with a continuation would make no progress. Keep the
  // oversized value so pack() emits its usual insufficient-budget response.
  if (!low) {
    card.text=chars.slice(start).join('');
    card.nextOffset=null;
    return false;
  }
  card.text=chars.slice(start,start+low).join('');
  card.nextOffset=start+low;
  return true;
}

function pack(q,entries,d,capacity,detail,ctx,request) {
  if(q.command==='show' && q.offset!==undefined && (!Number.isSafeInteger(q.offset)||q.offset<0))
    throw Error('Invalid offset');
  const warnings = new Map();
  for (const {v} of entries) for (const dispute of v.disputes) {
    warnings.set(dispute.src+'/'+dispute.dst,dispute);
  }
  const total = q.conditions.length;
  // Keep the route and degradation visible on a tight overview budget.
  // Verbose queue counters are available via explain or larger packets.
  const {mode,selection,reason,encoded,skipped,device,partial,route,cache,graph,unprocessedFrom} = d;
  const diagnostics = detail==='overview' && !q.explain
    ? {mode,selection,reason,encoded,skipped,device,partial,route,cache,graph,unprocessedFrom} : d;
  const answer = {result:[],diagnostics,incomplete:false,missing:Array.from({length:total},(_,i)=>i),disputes:[],withhold:false};
  const covered = new Set();
  const omitted = [];
  const report = {method:'utf8-upper-estimate',capacity,charged:capacity};
  answer.budget = report;
  let truncated = false, requiredMissing = false;
  for (const warning of warnings.values()) {
    answer.disputes.push(warning);
    if (size(answer) > capacity) { answer.disputes.pop(); truncated=true; break; }
  }
  if (warnings.size) answer.withhold = true;
  for (const entry of entries) {
    const {v,ranks,covered:matches}=entry;
    if (answer.result.length===q.limit) break;
    const card = detail==='adaptive'?adaptiveCard(ctx,q,request,entry):view(v,detail,q.explain ? ranks : undefined);
    answer.result.push(card);
    if (q.command==='show' && typeof card.text==='string' &&
        (q.offset!==undefined || size(answer)>capacity) && pageText(answer,card,q.offset??0,capacity)) {
      truncated=true;
      answer.withhold=true;
      continue;
    }
    if (size(answer) > capacity) {
      answer.result.pop();
      truncated = true;
      if (entry.required || v.pinned || v.retention==='PERMANENT' || ranks.direct || ranks.exact ||
          v.flags.includes('NEEDS_REVIEW') || v.flags.includes('DISPUTED')) requiredMissing=true;
      if (omitted.length<4) omitted.push(v.id);
      continue;
    }
    for (const i of matches) covered.add(i);
    if (v.flags.includes('NEEDS_REVIEW') || v.flags.includes('DISPUTED')) answer.withhold=true;
  }
  answer.missing = answer.missing.filter(i=>!covered.has(i));
  if(d.anchor==='matched' && !answer.result.some(v=>v.line)) {
    diagnostics.anchor='omitted';
    requiredMissing=true;
  }
  // An optional omission list must never evict a complete card.
  while (omitted.length && size({...answer,omitted})>capacity) omitted.pop();
  if (omitted.length) answer.omitted=omitted;
  // Clipping optional lower-ranked candidates does not make a covered,
  // verified answer unsafe. Always stop on a missing required constraint.
  const gap = Boolean(requiredMissing || d.partial || d.unprocessedFrom || answer.missing.length ||
    (!answer.result.length && (entries.length || (d.route!=='guards' && ['search','show'].includes(q.command)))));
  answer.incomplete = truncated || gap;
  if (gap) answer.withhold=true;
  if (size(answer)>capacity) {
    const short = {result:[],incomplete:true,withhold:true,diagnostics:{selection:d.selection,mode:d.mode,
      reason:'INSUFFICIENT_BUDGET',encoded:d.encoded},budget:report};
    if (size(short)>capacity) return {result:[],incomplete:true,withhold:true,error:'INSUFFICIENT_BUDGET'};
    return short;
  }
  return answer;
}

// Packaging and debiting share one short transaction after all worker awaits.
// No parallel child can reserve the same remaining task window. Transport
// retries reuse an authenticated request ID. Repeated reads use new IDs.
export function deliver(db,ctx,q,entries,d,limits) {
  const task = keyFor([ctx.projectId,ctx.task]);
  const agent = keyFor([task,ctx.agent,ctx.role]);
  const request = keyFor([agent,ctx.session,ctx.requestId ?? randomUUID()]);
  const fingerprint = keyFor([ctx.generation,ctx.treeId,ctx.snapshot,ctx.changesOnly,q,
    entries.map(({v})=>v.id)]);
  const detail = q.detail ?? (q.command==='show' ? 'verification' : q.command==='context' ? 'overview' : 'card');
  const bytes = q.tokens ?? limits.tokens;
  if (!Number.isSafeInteger(bytes) || bytes<1) throw new Error('Invalid token budget');
  db.exec('SAVEPOINT deliver');
  try {
    const read = db.prepare('SELECT * FROM search_budgets WHERE scope=?');
    const before = [read.get(task) ?? {ceiling:limits.task,spent:0},read.get(agent) ?? {ceiling:limits.agent,spent:0}];
    const prior = db.prepare('SELECT * FROM search_deliveries WHERE id=?').get(request);
    if (prior && prior.fingerprint!==fingerprint) throw new Error('Delivery changed; use a new request ID');
    const remaining = before.map(({spent,ceiling},i)=>Math.min(ceiling,i ? limits.agent:limits.task)-spent);
    const capacity = prior?.capacity ?? Math.max(0,Math.min(bytes,limits.tokens,...remaining));
    const answer = pack(q,entries,d,capacity,detail,ctx,request);
    if (answer.budget) {
      const cost = prior?.cost ?? size(answer);
      answer.budget.charged = cost;
      if (!prior) {
        if(answer.result.some(card=>card.receipt)) issue(db,ctx,answer.result);
        const debit = db.prepare(`INSERT INTO search_budgets VALUES(?,?,?)
          ON CONFLICT(scope) DO UPDATE SET spent=spent+excluded.spent`);
        debit.run(task,cost,limits.task);
        debit.run(agent,cost,limits.agent);
        db.prepare('INSERT INTO search_deliveries VALUES(?,?,?,?)').run(request,fingerprint,cost,capacity);
      }
    }
    db.exec('RELEASE deliver');
    return answer;
  } catch (e) {
    db.exec('ROLLBACK TO deliver; RELEASE deliver');
    throw e;
  }
}
