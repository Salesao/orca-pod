import {tokens} from '../memory-chunks.mjs';
import fs from 'node:fs';
import {localPath} from '../memory-files.mjs';
import {digest} from './project.mjs';
import {visibility,hydrate} from './knowledge.mjs';
import {utility,ticket} from './utility.mjs';

const modes=['auto','precise','related','investigate','design','history'];
const historical=/\b(regression|regressed|previously|revert|history|formerly)\b|регресси|истори[ию]|раньше/iu; // ru-fixture
const design=/\b(design|architecture|redesign|refactor|migration)\b|архитектур|рефактор|миграци/iu; // ru-fixture
const investigation=/\b(bug|debug|failure|crash|investigate|risk|security|why)\b|ошибк|сбой|почему|расслед/iu; // ru-fixture
const trivial=/^(?:fix (?:a |the )?typo|correct spelling|исправ(?:ь|ить) опечатку)[.!]?$/iu; // ru-fixture

export function classify(q) {
  if(q.anchor!==undefined && (q.command!=='search'||typeof q.anchor!=='string'||
    q.anchor.length>512||q.anchor.trim().length<5||/[\r\n\0]/.test(q.anchor))) throw Error('Invalid adaptive anchor');
  if(q.symbol!==undefined && (typeof q.symbol!=='string'||q.symbol.length>512||!q.symbol.trim()))
    throw Error('Invalid adaptive symbol');
  if(q.command==='context') {
    if(q.work || q.history || q.symbol || q.conditions.length) throw Error('Invalid adaptive context');
    return {...q,work:'precise'};
  }
  if(q.command!=='search'||!modes.includes(q.work??'auto')||q.track!==undefined&&typeof q.track!=='boolean')
    throw Error('Invalid adaptive search');
  let work=q.work??'auto';
  if(q.history || work==='history' || historical.test(q.value)) work='history';
  else if(design.test(q.value)) work='design';
  else if(investigation.test(q.value)) work='investigate';
  else if(work==='auto') work=trivial.test(q.value)?'precise':'related';
  if(work==='precise' && (q.conditions.length || q.independent || q.vector==='always' || q.symbol || q.attributes || q.anchor))
    work='related';
  return {...q,work,history:work==='history'};
}

function protectedCard(v) {
  return v.pinned || v.retention==='PERMANENT' || ['requirement','constraint'].includes(v.kind) ||
    v.flags.includes('NEEDS_REVIEW') || v.flags.includes('DISPUTED') || v.disputes.length;
}

// Do not rely on top-k, semantic similarity, requested kind, or cached ranks
// for obligations. Historical exploration must also retain current safeguards.
function guards(db,ctx,q,d,maximum) {
  const filter={...q,history:false,kind:undefined,candidates:false,proposals:false};
  const view=visibility(db,ctx,filter);
  const cut=Math.min(ctx.snapshot??Number.MAX_SAFE_INTEGER,q.knownAt??Number.MAX_SAFE_INTEGER);
  const ids=db.prepare(`SELECT v.id FROM versions v JOIN knowledge k ON v.knowledge_id=k.id
    WHERE (`+view.sql+`) AND (
      v.kind IN ('requirement','constraint') OR k.pinned OR k.retention='PERMANENT'
      OR (? AND EXISTS (SELECT 1 FROM policy_history p WHERE p.knowledge_id=k.id AND p.event<=?
        AND (p.pinned OR p.retention='PERMANENT')))
      OR EXISTS(SELECT 1 FROM applicability a WHERE a.version_id=v.id AND a.since<=? AND
        (a.until IS NULL OR a.until>?) AND (instr(a.flags,'NEEDS_REVIEW') OR instr(a.flags,'DISPUTED')))
      OR v.id IN (SELECT value FROM json_each(?)))
    ORDER BY v.event DESC,v.rowid LIMIT ?`)
    .all(...view.params,+(cut<Number.MAX_SAFE_INTEGER),cut,cut,cut,JSON.stringify([...(ctx.stale||[])]),maximum+1);
  if(ids.length>maximum) d.partial=true;
  const found=new Map();
  for(const {id} of ids.slice(0,maximum)) {
    const v=hydrate(db,ctx,filter,id);
    if(v && protectedCard(v)) found.set(id,{v,required:true,ranks:{},covered:[]});
    if(found.size>q.limit) break;
  }
  return found;
}

function relevance(role,work,v,r,feedback) {
  let score=r.priority||0;
  if(r.graph) score+=0.12;
  if(role==='planner' && ['decision','constraint','requirement'].includes(v.kind)) score+=0.08;
  if(role==='implementer' && v.evidence.some(e=>e.available && e.path)) score+=0.06;
  if(role==='reviewer' && v.evidence.some(e=>e.available && e.method==='tested')) score+=0.08;
  if(/chief/.test(role) && ['decision','verdict','risk'].includes(v.kind)) score+=0.08;
  if(work==='investigate' && ['decision','risk'].includes(v.kind)) score+=0.05;
  if(feedback?.samples>=3)
    score+=0.01*(feedback.used+feedback.avoided-feedback.incorrect*2)/feedback.samples;
  return score;
}

// Match the caller's existing line against bounded, visible evidence only.
// One hit within these candidates is a hint, never a repository-wide proof.
// Repeat after every cache hit, even if the stored version did not change.
function locate(ctx,q,d,entries) {
  if(!q.anchor) return;
  d.anchor='frozen';
  if(ctx.snapshot!=null || ctx.changesOnly || q.knownAt!=null || q.at!=null || q.history) return;
  const paths=new Map();
  for(const entry of entries) {
    if(!entry.v.applicable) continue;
    for(const source of entry.v.evidence) {
      if(!source.available || source.type!=='file' || source.tree_id!==ctx.treeId || !source.path || !source.revision) continue;
      const prior=paths.get(source.path);
      if(prior && prior.source.revision!==source.revision) {d.anchor='unverified';return;}
      if(!prior) paths.set(source.path,{entry,source});
      if(paths.size>16) {d.anchor='budget';return;}
    }
  }
  let bytes=1024*1024,hit;
  d.anchor='unverified';
  try {
    for(const {entry,source} of paths.values()) {
      const path=localPath(ctx.root,source.path,{kind:'file'});
      const stat=fs.lstatSync(path);
      if(!stat.isFile() || stat.size>bytes) {d.anchor='budget';return;}
      const body=fs.readFileSync(path);
      bytes-=body.length;
      if(bytes<0 || digest(body)!==source.revision) return;
      for(const [i,line] of body.toString('utf8').split('\n').entries()) {
        if(line.trim()!==q.anchor.trim()) continue;
        if(hit) {d.anchor='ambiguous';return;}
        hit={entry,source,line:i+1};
      }
    }
  } catch {return;}
  d.anchor=hit?'matched':'absent';
  if(hit) {
    hit.entry.location={source:hit.source,line:hit.line};
    hit.entry.score=Number.MAX_SAFE_INTEGER;
  }
}

export function selectAdaptive(db,ctx,q,rows,d,limits) {
  d.work=q.work;
  const must=guards(db,ctx,q,d,Math.min(limits.scan,512));
  const options=[];
  const current=!q.history && q.at==null && q.knownAt==null;
  for(const {id,covered,...ranks} of rows) {
    if(q.work==='precise' && !ranks.direct && !ranks.exact) continue;
    const v=must.get(id)?.v??hydrate(db,ctx,q,id);
    if(!v) continue;
    const required=!!(ranks.direct||ranks.exact||protectedCard(v)||must.has(id));
    const entry={v,covered,ranks,required};
    if(required) must.set(id,entry);
    else {
      const stats=current?utility(db,ctx,id):undefined;
      if(q.explain && stats) ranks.utility=stats;
      options.push({...entry,score:relevance(ctx.role,q.work,v,ranks,stats)});
    }
  }
  locate(ctx,q,d,[...must.values(),...options]);
  const picked=[...must.values()].sort((a,b)=>Number(!!b.ranks.direct)-Number(!!a.ranks.direct));
  const seen=new Set(picked.flatMap(e=>e.covered));
  for(const entry of options) {
    if(!entry.covered.some(i=>!seen.has(i))) continue;
    for(const i of entry.covered) seen.add(i);
    entry.required=true;
    picked.push(entry);
  }
  if(picked.length>q.limit) {d.partial=true; d.reason='REQUIRED_RESULT_LIMIT';}
  const deep=['investigate','history','design'].includes(q.work)||q.independent;
  const width=deep?(q.work==='design'?4:3):1;
  let left=width;
  // Related navigation has one optional slot. Prefer the requested symbol's
  // file to a graph neighbour without promoting either to mandatory evidence.
  const symbolPriority=entry=>q.work==='related' && entry.ranks.symbolHit ? 1 : 0;
  for(const entry of options.sort((a,b)=>symbolPriority(b)-symbolPriority(a) || b.score-a.score)) {
    if(left===0 || picked.length>=q.limit) break;
    if(entry.required) continue;
    picked.push(entry);
    left--;
  }
  return picked.slice(0,q.limit);
}

// Excerpt only self-contained observation lines. If another line could
// qualify the statement, fall back to the full version. Spans use JS offsets.
const qualifier=/\b(not|no|never|unless|except|only|must|avoid|if|until|instead|however|but|without|depends|before|after|obsolete)\b|(?:^|\s)(?:не|кроме|только|если|нельзя|но|без|до|после)\s/iu; // ru-fixture
function fragment(v,q,required) {
  if(required || v.kind!=='observation' || v.rationale || !v.applicable || q.history ||
    !v.text.includes('\n') || qualifier.test(v.text) || /```|^\s*[-*>#]/m.test(v.text)) return {};
  const words=new Set(tokens(q.value));
  let best=0,part={};
  for(const m of v.text.matchAll(/[^\r\n]+/g)) {
    const score=[...new Set(tokens(m[0]))].filter(t=>words.has(t)).length;
    if(score>best && m[0].length>=12 && /(?:[.!?]$|^L\d+ )/.test(m[0])) {
      best=score;
      part={text:m[0],span:[m.index,m.index+m[0].length]};
    }
  }
  return part;
}

export function adaptiveCard(ctx,q,request,{v,ranks,required,location}) {
  const {id,kind,scope,flags,state,applicable,text}=v;
  const source=location?.source ?? v.evidence.find(e=>e.available && e.path && e.tree_id===ctx.treeId) ??
    v.evidence.find(e=>e.available)??v.evidence[0];
  return {id,kind,scope,flags,state,applicable,required,text,...fragment(v,q,required),
    source:source?.path||source?.source,revision:source?.revision||undefined,method:source?.method,
    available:!!source?.available,graph:ranks.graph||undefined,line:location?.line,
    receipt:ticket(ctx,q,request,id),ranks:q.explain?ranks:undefined};
}
