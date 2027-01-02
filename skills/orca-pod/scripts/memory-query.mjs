#!/usr/bin/env node
import {request} from './store/client.mjs';
import {resolveProject} from './store/project.mjs';
import { fileURLToPath } from 'node:url';
import { existsSync, realpathSync } from 'node:fs';
import { projectRoot, readLocalFile } from './memory-files.mjs';
import { searchRanked, intent } from './memory-rank.mjs';
import { walk } from './memory-knowledge.mjs';
import { countChunks, selection, queryCosines, vectorStatus } from './memory-vectors.mjs';
import { readById, collectCorpus, readIndex, checkFreshness, forSearch } from './memory-index.mjs';

const usage = 'Usage: memory-query.mjs search <query> [--mode basic|local] [--history] [--adaptive] [--work auto|precise|related|investigate|design|history] [--symbol NAME] [--anchor LINE] [--explain] [--limit N] | show <id> [--offset N] | recent [--limit N] | context [--adaptive] | status | links <id> | topics';
function parse(args) {
  const command=args.shift();
  if (!['search','show','recent','context','status','links','topics'].includes(command)) throw new Error(usage);
  const opt={command,value:null,limit:8,offset:0};
  if (['search','show','links'].includes(command)) {
    opt.value=args.shift();
    if (typeof opt.value!=='string' || (command!=='search' && !opt.value.trim())) throw new Error(usage);
  }
  const seen=new Set();
  while (args.length) {
    const flag=args.shift();
    if (seen.has(flag)) throw new Error(usage);
    seen.add(flag);
    if (command==='search' && ['--explain','--history'].includes(flag)) opt[flag.slice(2)]=true;
    else if(['search','context'].includes(command) && flag==='--adaptive') opt.detail='adaptive';
    else if(command==='search' && ['--work','--symbol','--anchor'].includes(flag) && args[0]?.trim() && !args[0].startsWith('--')) {
      opt.detail='adaptive';
      opt[flag.slice(2)]=args.shift();
    }
    else if (command==='search' && flag==='--mode' && ['basic','local'].includes(args[0])) opt.mode=args.shift();
    else {
      const n=args.shift();
      if (!/^\d+$/.test(n) || !Number.isSafeInteger(Number(n))) throw new Error(usage);
      if (['search','recent'].includes(command) && flag==='--limit' && n>=1 && n<=20) opt.limit=Number(n);
      else if (command==='show' && flag==='--offset') opt.offset=Number(n);
      else throw new Error(usage);
    }
  }
  return opt;
}
function view(source,index) {
  const taskId=source.id.startsWith('record:') ? source.id.slice(7) : null;
  const supersededBy=taskId ? index.sources.filter(s=>Array.isArray(s.supersedes) && s.supersedes.includes(taskId)).map(s=>s.id) : [];
  return {id:source.id,path:source.path,kind:source.kind,title:source.title,date:source.date,verification:source.verification,outcome:source.outcome,report:source.pipeline?.report ?? null,supersedes:source.supersedes ?? [],supersededBy};
}
async function main() {
  if (process.argv[2]==='--help') {console.log(usage);return;}
  let options;
  try { options=parse(process.argv.slice(2)); } catch(e) { console.error(e.message); process.exitCode=2; return; }
  const project=resolveProject(process.cwd());
  if(project.status!=='legacy' || !existsSync(project.root+'/.orca-pod/memory/.index/index.json')) {
    if(process.env.ORCA_REVIEW_ID) options.reviewId=process.env.ORCA_REVIEW_ID;
    if(options.value===null) delete options.value;
    console.log(JSON.stringify(await request(process.cwd(),options)));
    return;
  }
  if(options.detail==='adaptive') throw Error('MIGRATION_REQUIRED: adaptive search requires the versioned store');
  if(process.env.ORCA_CHANGES_ONLY==='1'||process.env.ORCA_REVIEW_ID) throw Error('MIGRATION_REQUIRED: legacy memory has no isolated review cut');
  const root=project.root, index=readIndex(root);
  const direct=options.command==='search'?readById(root,options.value.trim()):null;
  const migrationRequired = true;
  const ranked = !direct && ['search','links','topics'].includes(options.command) ? forSearch(index) : index;
  // An unrelated damaged file must not hide an accessible review report.
  let sources, incomplete=false;
  try { sources=direct?[direct]:collectCorpus(root); }
  catch (error) {
    if (options.command!=='show') throw error;
    const current=readById(root,options.value);
    if (!current) throw error;
    sources=[current];
    incomplete=true;
  }
  const freshness=direct
    ? {...checkFreshness(root,{sources:index.sources.filter(s=>s.id===direct.id)},sources),scope:'source'}
    : incomplete
      ? {...checkFreshness(root,{sources:index.sources.filter(s=>s.id===options.value)},sources),
        stale:true,scope:'source',reason:'Project inventory incomplete'}
      : checkFreshness(root,index,sources);
  let result,diagnostics;
  const setting=selection(root);
  if (options.command==='status') {
    result={schemaVersion:index.schemaVersion,algorithmVersion:index.algorithmVersion,sources:index.sources.length,
      chunks:index.schemaVersion===2?countChunks(index):0,space:index.vectors?.space??null,
      vectors:index.vectors?.hashes?.length??0,selection:setting.mode,model:setting.id??null,reason:setting.reason,
      splitVersion:index.splitVersion??null,storageVersion:index.storageVersion??null,
      knowledgeVersion:index.knowledgeVersion??null,...vectorStatus(root,index,setting)};
  } else if (['links','topics'].includes(options.command)) {
    if (!ranked.graph) throw new Error('Memory graph unavailable. Ask the writer to run memory-sync.mjs --index-only.');
    if (options.command==='topics') result={topics:ranked.topics,conflicts:ranked.conflicts};
    else {
      if (!Object.hasOwn(ranked.graph,options.value)) throw new Error('Source not indexed');
      result=[...walk(ranked.graph,options.value),...ranked.graph[options.value].filter(e=>!e.to).map(e=>({id:null,path:[e]}))];
    }
  } else if (options.command==='search') {
    const mode=options.mode ?? setting.mode;
    const query=options.value.trim();
    diagnostics={selection:mode,mode,reason:setting.reason,encoded:0};

    if (!query) result=[];
    else if (direct) {
      diagnostics.mode='direct';
      result=[{...view(direct,index),score:1,exact:1,excerpt:direct.text.slice(0,300),current:true}];
    } else {
      if (index.schemaVersion === 1) {
        diagnostics.mode='basic';
        diagnostics.reason='Read-only v1 snapshot. Run orca-pod-memory-migrate outside review.';
      }
      const stale=new Set([...freshness.changed,...freshness.missing]);
      const opts={history:options.history,explain:options.explain,stale};
      if (diagnostics.mode==='local' && intent(query).terms.size) {
        const exact=intent(query).symbol && searchRanked(ranked,query,2,opts).filter(r=>r.exact);
        if (exact && exact.length===1) {
          diagnostics.mode='basic'; diagnostics.reason='Unique exact identifier'; diagnostics.skipped=true;
        } else {
          try {
            if (setting.mode!=='local') throw new Error('Select a local model first');
            opts.cosines=await queryCosines(root,index,setting,query,diagnostics);
          } catch (e) {
            diagnostics.mode='basic'; diagnostics.reason=e.message;
          }
        }
      }
      result=searchRanked(ranked,query,options.limit,opts);
    }
  }
  else if (options.command==='recent') result=index.sources.filter(s=>s.kind!=='memory').sort((a,b)=>String(b.date).localeCompare(String(a.date)) || a.id.localeCompare(b.id)).slice(0,options.limit).map(s=>view(s,index));
  else if (options.command==='show') {
    const indexed = index.sources.some(s=>s.id===options.value);
    const source=sources.find(s=>s.id===options.value) ?? index.sources.find(s=>s.id===options.value);
    if (!source) throw new Error(`Source not found: ${options.value}`);
    try {
      const current=sources.find(s=>s.id===source.id);
      if (!current) throw new Error('Source missing or excluded from inventory');
      const chars=Array.from(current.text);
      const text=chars.slice(options.offset,options.offset+20000).join('');
      result={...view(source,index),text,offset:options.offset,nextOffset:options.offset+20000<chars.length?options.offset+20000:null,current:true,indexed,changed:freshness.changed.includes(source.path)};
    } catch(e) { result={...view(source,index),unavailable:true,error:e.message}; process.exitCode=1; }
  } else {
    let remaining=6000, truncated=false; const pages=[];
    for (const name of ['MEMORY.md','activeContext.md']) {
      const relative=`.orca-pod/memory/${name}`;
      try { const chars=Array.from(readLocalFile(root,relative).toString('utf8')); const text=chars.slice(0,remaining).join(''); if(chars.length>remaining) truncated=true; remaining-=Array.from(text).length; pages.push({path:relative,text}); }
      catch(e) { pages.push({path:relative,unavailable:true,error:e.message}); }
    }
    const recent=index.sources.filter(s=>s.kind==='record').sort((a,b)=>String(b.date).localeCompare(String(a.date)) || a.id.localeCompare(b.id)).slice(0,5).map(s=>view(s,index));
    result={pages,truncated,recent};
  }
  const built = Date.parse(index.generatedAt);
  const snapshot = { generatedAt: index.generatedAt ?? null,
    ageSeconds: Number.isFinite(built) ? Math.max(0, Math.floor((Date.now()-built)/1000)) : null };
  console.log(JSON.stringify({status:freshness.stale?'STALE':'CURRENT',snapshot,migrationRequired,diagnostics,...(direct?{freshnessScope:direct.id}:{}),
    ...(freshness.stale?{warning:'Read the current report or use show file:<path>. See freshness.added for sources outside the snapshot.',freshness}:{}),result},null,2));
}
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch(e) { console.error(`MEMORY QUERY ERROR: ${e.message}`); process.exitCode=1; }
}
