// Opt-in offline test. Only regular, explicitly listed UI source blobs from
// HEAD enter a temporary project. No checkout, filters, source execution,
// working tree inspection, or retrieval of the original project memory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {dirname,join,basename} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

assert(process.env.ORCA_EVAL_PROJECTS,'Set ORCA_EVAL_PROJECTS to a private project manifest');
const files=JSON.parse(fs.readFileSync(process.env.ORCA_EVAL_PROJECTS,'utf8'));
assert(files && typeof files==='object' && !Array.isArray(files) && Object.keys(files).length===4);
for(const [name,paths] of Object.entries(files)) {
  assert.match(name,/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/);
  assert(Array.isArray(paths) && paths.length>=2 && new Set(paths).size===paths.length);
  for(const path of paths) {
    assert.match(path,/^(?:lib|src)\/(?:[\w-]+\/)*[\w.-]+\.(?:dart|tsx)$/);
  }
}
const sibling=fs.realpathSync(process.argv[2]);
const results=join(sibling,'OrcaPod-Memory-Results');
const assetRoot=join(results,'lab/home/.orca-pod/models-v1');
const label=process.argv[4]??'project-service';
assert.match(label,/^project-service(?:-[a-z0-9.-]+)?$/);
const output=join(results,label);
const reference=process.argv[5] ? JSON.parse(fs.readFileSync(process.argv[5])) : null;
const graphify=fs.realpathSync(process.argv[3]);
assert.equal(basename(graphify),'graphify');
assert.equal(process.platform,'darwin','This protocol requires sandbox-exec for offline Graphify');
assert.equal(fs.realpathSync(results),results);
fs.mkdirSync(output,{mode:0o700,recursive:true});
assert.equal(fs.realpathSync(output),output);
const base=fs.mkdtempSync(join(output,'run-'));
const bin=join(base,'bin');
fs.mkdirSync(bin);
const wrapper='#!/bin/sh\nexec /usr/bin/sandbox-exec -p \'(version 1) (allow default) (deny network*)\' "$GRAPHIFY_LOCAL" "$@"\n';
fs.writeFileSync(join(bin,'graphify'),wrapper,{mode:0o700});
const ordinary={HOME:base,USERPROFILE:base,PATH:bin+':'+process.env.PATH,TMPDIR:base,
  LANG:'en_US.UTF-8',XDG_CACHE_HOME:base,GIT_CONFIG_NOSYSTEM:'1',GIT_OPTIONAL_LOCKS:'0',
  GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GRAPHIFY_LOCAL:graphify,DO_NOT_TRACK:'1',
  ORCA_MODEL_HOME:assetRoot,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'};
for(const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env,ordinary);
const {request}=await import('../../skills/orca-pod/scripts/store/client.mjs');
const sha=x=>createHash('sha256').update(x).digest('hex');
const git=(cwd,...args)=>{
  const result=spawnSync('git',['-c','core.hooksPath=/dev/null','-C',cwd,...args],{timeout:8000,env:ordinary,maxBuffer:512*1024});
  assert.equal(result.status,0,'git '+args[0]+' in '+basename(cwd));
  return result.stdout;
};
const signal=pid=>{try {process.kill(pid,0);return true;} catch {return false;}};
const version=spawnSync('graphify',['--version'],{env:ordinary,encoding:'utf8'});
assert.equal(version.status,0);
const data={node:process.version,graphify:(version.stdout+version.stderr).trim(),created:new Date().toISOString(),network:'Graphify macOS sandbox deny network*',
  harness:sha(fs.readFileSync(fileURLToPath(import.meta.url))),projects:[],isolatedChecks:0};
const projects=[];
const agent=(session,index=0)=>({session,agent:'worker'+index,task:'project-probe',role:'standalone'});
const call=(p,command,extra={},host=agent('one'))=>request(p.copy,{command,...extra},host);

function extract(name) {
  const origin=join(sibling,name),copy=join(base,name);
  assert.equal(fs.realpathSync(origin),origin);
  const allow=files[name];
  const head=git(origin,'show','--no-patch','--format=%H','HEAD').toString().trim();
  assert.match(head,/^[0-9a-f]{40,64}$/);
  const blobs=git(origin,'ls-tree','-z','HEAD','--',...allow).toString().split('\0').filter(Boolean);
  fs.mkdirSync(copy);
  git(copy,'init','-b','main');
  const manifest=[];
  for(const entry of blobs) {
    const [meta,path]=entry.split('\t');
    const [mode,kind,oid]=meta.split(' ');
    assert(allow.includes(path) && kind==='blob' && mode==='100644');
    const body=git(origin,'show','--no-textconv','HEAD:'+path);
    // Verify that the object did not change between ls-tree and show.
    assert.equal(createHash(oid.length===40?'sha1':'sha256').update('blob '+body.length+'\0').update(body).digest('hex'),oid);
    if(body.length>100000 || /(?:BEGIN .*PRIVATE KEY|Bearer\s+|https?:\/\/|api[_-]?key|password|secret|access[_-]?token|[A-Za-z0-9+/]{64,})/i.test(body.toString())) continue;
    fs.mkdirSync(dirname(join(copy,path)),{recursive:true});
    fs.writeFileSync(join(copy,path),body,{mode:0o600,flag:'wx'});
    manifest.push({path,oid,sha256:sha(body),bytes:body.length});
  }
  assert(manifest.length>=2,'Insufficient approved UI blobs in '+name);
  assert.equal(git(origin,'show','--no-patch','--format=%H','HEAD').toString().trim(),head);
  git(copy,'add','--',...manifest.map(f=>f.path));
  git(copy,'-c','user.name=Local','-c','user.email=test@example.invalid','commit','-m','UI sample');
  const report={name,head,files:manifest,copied:manifest.length};
  data.projects.push(report);
  const project={copy,report,items:[]};
  projects.push(project);
  return project;
}

async function start(p) {
  const begin=performance.now();
  await call(p,'init');
  const {result:status}=await call(p,'status');
  p.pid=status.pid;
  Object.assign(p.report,{projectHash:sha(status.projectId),generation:status.generation,sqlite:status.sqlite});
  const fresh=await call(p,'sync');
  assert.equal(fresh.graph.status,'updated',p.report.name+' graph status '+fresh.graph.status);
  const bytes=fs.readFileSync(join(p.copy,'graphify-out/graph.json'));
  const graph=JSON.parse(bytes);
  const labels=graph.nodes;
  p.report.graph={version:fresh.graph.version,nodes:labels.length,edges:(graph.links??graph.edges).length,
    hash:sha(bytes),initAndGraphMs:performance.now()-begin};
  for(const file of p.report.files) {
    const source=fs.readFileSync(join(p.copy,file.path),'utf8');
    const frozen=reference?.projects.find(q=>q.name===p.report.name && q.head===p.report.head)
      ?.files.find(row=>row.sha256===file.sha256 && row.path===file.path)?.declaration;
    if(reference) assert.ok(frozen,'Missing frozen input');
    const nodes=labels.filter(n=>n.source_file===file.path && /^[a-zA-Z][a-zA-Z0-9_]{2,}(?:\(\))?$/.test(n.label))
      .sort((a,b)=>Number(/^[A-Z]/.test(b.label))-Number(/^[A-Z]/.test(a.label)));
    for(const node of nodes) {
      const symbol=node.label.replace(/\(\)$/,'');
      const match=new RegExp('\\b(?:class|const|function|enum|interface|type|mixin|extension|Widget|String)\\s+'+symbol+'\\b').exec(source);
      if(frozen && sha(symbol)!==frozen.symbolHash) continue;
      if(!match || p.items.some(x=>x.symbol===symbol)) continue;
      const line=source.slice(0,match.index).split('\n').length;
      const item=await call(p,'publish',{operationId:randomUUID(),scope:{project:true},kind:'observation',
        subject:symbol,text:'The UI source declares '+symbol+' in '+basename(file.path)+'.',
        evidence:[{path:file.path,method:'observed',fragment:match[0],fragmentId:'L'+line,revision:file.sha256}]});
      assert.equal(item.state,'ACTIVE');
      p.items.push({id:item.id,symbol,label:node.label,file});
      file.declaration={line,symbolHash:sha(symbol),versionHash:sha(item.id)};
      break;
    }
  }
  if(reference) assert.equal(p.items.length,p.report.files.length,p.report.name+' missing previously observed symbols');
  assert(p.items.length>=2,p.report.name+' missing independent declarations');
  const action=async (item,i)=>{
    const session=i%2?'two':'one';
    const exact=await call(p,'search',{value:item.symbol,limit:1,explain:true},agent(session,i));
    assert.equal(exact.result[0]?.id,item.id);
    assert.equal(exact.diagnostics.encoded,0);
    const lookup=await call(p,'search',{value:'zzSyntheticNoWord',symbol:item.label,limit:10,detail:'ids',explain:true},agent(session,i));
    assert.equal(lookup.diagnostics.graph,'structural');
    assert(lookup.result.some(v=>v.id===item.id && v.ranks.graph),p.report.name+' missing structural hit');
    const proof=await call(p,'show',{id:item.id},agent(session,i));
    assert.equal(proof.result[0].evidence[0].revision,item.file.sha256);
  };
  await Promise.all(p.items.map(action));
  p.report.basic={sessions:2,exact:p.items.length,proofs:p.items.length,structural:p.items.length,e5:0};
  console.log(p.report.name,'basic',p.items.length);
}

async function mutation(p) {
  const [item,neighbor]=p.items;
  const path=join(p.copy,item.file.path);
  const initial=fs.readFileSync(path);
  const events=[];
  for(const step of ['edit','restore','delete','restore']) {
    if(step==='edit') fs.appendFileSync(path,'\n// isolated verification\n');
    if(step==='delete') fs.unlinkSync(path);
    if(step==='restore') fs.writeFileSync(path,initial);
    const read=await call(p,'show',{id:item.id});
    const v=read.result[0],changed=step!=='restore';
    assert.equal(v.flags.includes('SOURCE_MISSING'),changed);
    assert.equal(Boolean(v.evidence[0].available),!changed);
    assert.equal(read.withhold,changed);
    const other=await call(p,'show',{id:neighbor.id});
    assert.equal(other.result[0].applicable,true);
    const status=await call(p,'search',{value:'zzSyntheticNoWord',symbol:item.label,detail:'ids'});
    assert.equal(status.diagnostics.graph,changed?'stale':'structural');
    if(changed) assert.equal(status.result.length,0);
    events.push({step,flags:v.flags,withhold:read.withhold,graph:status.diagnostics.graph,neighbor:true});
  }
  p.report.events=events;
}

async function semantic(p) {
  const start=performance.now();
  await call(p,'configure',{setting:{mode:'local',id:'e5-small',preference:'cpu',device:'cpu'},operationId:randomUUID()});
  const {diagnostics:d}=await call(p,'sync',{indexOnly:true});
  assert.equal(d.mode,'local',d.reason);
  assert.equal(d.vectors,p.items.length);
  const checks=await Promise.all(p.items.slice(0,2).map(async (item,index)=>{
    const result=await call(p,'search',{value:'Where is the UI declaration of '+item.symbol+'?',vector:'always',detail:'ids',explain:true},
      agent(index?'two':'one',index));
    assert.equal(result.diagnostics.mode,'local',result.diagnostics.reason);
    assert(result.diagnostics.encoded>0 && result.result.some(x=>x.id===item.id && x.ranks.vector));
    return {encoded:result.diagnostics.encoded,rank:result.result.findIndex(x=>x.id===item.id)+1,
      vectorRank:result.result.find(x=>x.id===item.id).ranks.vector};
  }));
  p.report.local={ms:performance.now()-start,vectors:d.vectors,device:d.device,checks};
  console.log(p.report.name,'local',d.vectors);
}
async function stop(p) {
  if(!p.pid || p.closed) return;
  for(const session of ['one','two']) await call(p,'close',{},agent(session));
  for(let n=0;n<100 && signal(p.pid);n++) await delay(50);
  p.report.closed=!signal(p.pid);
  p.closed=p.report.closed;
  assert(p.closed);
}

try {
  for(const name of Object.keys(files)) await start(extract(name));
  assert.equal(new Set(projects.map(p=>p.report.projectHash)).size,4);
  for(const p of projects) for(const other of projects) if(p!==other) {
    const foreign=await call(p,'show',{id:other.items[0].id,history:true});
    assert.equal(foreign.result.length,0);
    data.isolatedChecks++;
  }
  for(const p of projects) {
    await mutation(p);
    await semantic(p);
    await stop(p);
  }
  fs.writeFileSync(join(output,'verified.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
} finally {
  for(const p of projects) await stop(p).catch(()=>{});
  if(base.startsWith(output+'/run-')) fs.rmSync(base,{recursive:true,force:true});
}
