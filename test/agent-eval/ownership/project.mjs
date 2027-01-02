// Isolated F09 workload. Only the public side of cases.py may arrive over stdin.
// The model cannot emit executable code. It can select one of three reviewed edits.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {request} from '../../../skills/orca-pod/scripts/store/client.mjs';

const [lab,name,size]=process.argv.slice(2);
const home=fs.realpathSync(process.cwd());
assert(home===fs.realpathSync(process.env.HOME)&&!fs.readdirSync(home).length);
const root=join(home,'project'), base=join(lab,'source'), scripts=join(base,'skills/orca-pod/scripts');
const started=performance.now(), elapsed=()=>performance.now()-started;
const input=JSON.parse(fs.readFileSync(0,'utf8'));
assert.deepEqual(Object.keys(input).sort(),['docs','tasks']);
const {tasks,docs}=input;
const sha=text=>createHash('sha256').update(text).digest('hex');
const log=(op,data={})=>console.log(JSON.stringify({op,at:Date.now(),elapsedMs:elapsed(),...data}));
const external=['R','Q0','Q1'].includes(name);
const legacy=name.startsWith('v15'),migrate=name.startsWith('migrate'),none=name==='code';
const local=name.endsWith('local'),mode=local?'local':'basic';
const setting=local?{mode,id:'e5-small',device:'cpu',preference:'cpu'}:{mode};
const docPath=join(root,'docs/superpowers/specs');
const current=!external&&!legacy&&!none;
const oldPath=join(root,'.orca-pod/memory');
const call=(command,data={},task='lifecycle')=>request(root,{command,...data},
  {role:'standalone',session:'work',task,agent:'worker'});
const weights=process.env.ORCA_MODEL_HOME;
fs.mkdirSync(docPath,{recursive:true});
const src=join(root,'src');
fs.mkdirSync(src);
function render(row,expr){return 'export function '+row.action+'('+row.args+'){return '+expr+';}\n';}
const filename=row=>join(src,row.label+'-'+row.action+'.mjs');
for(const row of tasks)fs.writeFileSync(filename(row),render(row,row.current),{flag:'wx'});
const folderBytes=dir=>fs.existsSync(dir)?fs.readdirSync(dir,{withFileTypes:true}).reduce((n,f)=>{
  const p=join(dir,f.name);
  return n+(f.isFile()?fs.statSync(p).size:f.isDirectory()?folderBytes(p):0);
},0):0;
let adapter,child,childExit,reader;
const letters='ABC';
async function infer(role,rows) {
  if(!rows.length)return [];
  const start=elapsed();
  child.stdin.write(JSON.stringify(rows.map(r=>r.prompt))+'\n');
  const raw=await reader.next();
  if(raw.done)throw Error('Local inference ended');
  const result=JSON.parse(raw.value);
  const {answers,mlxPeakBytes,modelCpuMs}=result;
  assert.equal(answers.length,rows.length);
  for(const [i,a] of answers.entries())assert.equal(a.promptHash,sha(rows[i].prompt));
  log('model',{role,ms:elapsed()-start,mlxPeakBytes,modelCpuMs,
    calls:answers.map((a,i)=>({id:rows[i].id,...a}))});
  return answers.map(a=>a.choice);
}
function oldDoc(d,index){
  const n=String(index+1).padStart(4,'0');
  fs.appendFileSync(join(oldPath,'MEMORY.md'),'- [ADR-'+n+'](deltas/'+n+'-'+d.label.toLowerCase()+'.md) — Decision '+n+'\n');
  fs.writeFileSync(join(oldPath,'deltas',n+'-'+d.label.toLowerCase()+'.md'),
    '---\ntype: delta\nstatus: accepted\ndate: 2026-01-03\ncommit: null\ntags: []\nrelated: []\n---\n# ADR-'+n+': '+d.label+'\n## Context\n## Decision\n'+d.text+'\n## Consequences\n');
}
function newDoc(d){
  return call('publish',{operationId:randomUUID(),subject:d.label,kind:'decision',
    text:d.text,scope:{project:true},evidence:[{source:d.label,method:'observed'}]});
}
const docFile=d=>fs.writeFileSync(join(docPath,d.label+'.md'),d.text+'\n');
async function setup(){
  let begin=elapsed();
  if(migrate||legacy){
    const {memoryTemplates}=await import(join(scripts,'memory-format.mjs'));
    const {saveSelection}=await import(join(scripts,'memory-model.mjs'));
    for(const dir of ['.index','records','deltas'])fs.mkdirSync(join(oldPath,dir),{recursive:true});
    for(const [p,data] of memoryTemplates('2026-01-03T00:00:00Z')) fs.writeFileSync(join(root,p),data);
    process.env.ORCA_MODEL_HOME=join(home,'weights');
    if(local)for(const d of ['runtime','models/G_E5'])fs.cpSync(join(weights,d),join(home,'weights',d),{recursive:true,mode:fs.constants.COPYFILE_FICLONE});
    saveSelection(root,setting);
    docs.forEach(oldDoc);
    const {validateMemory}=await import(join(scripts,'memory-format.mjs'));
    assert.deepEqual(validateMemory(root).errors,[]);
    const {syncIndex}=await import(join(scripts,'memory-sync.mjs'));
    const {diagnostics}=await syncIndex(root,{});
    assert.equal(diagnostics.mode,mode,diagnostics.reason);
    log(migrate?'legacyPreparation':'build',{ms:elapsed()-begin,encoded:diagnostics.encoded});
  }
  if(migrate){
    begin=elapsed();
    const res=await call('migrate',{apply:true});
    assert.equal(res.phase,'complete');
    assert.equal(res.diagnostics[0].mode,mode);
    log('migration',{ms:elapsed()-begin,imported:res.imported,encoded:res.diagnostics[0].encoded});
  }else if(current){
    await call('init',{setting});
    for(const doc of docs)await newDoc(doc);
    const {diagnostics:d}=await call('sync',{indexOnly:true});
    assert.equal(d.mode,mode,d.reason);
    log('build',{ms:elapsed()-begin,encoded:d.encoded});
  }else if(external){
    docs.forEach(docFile);
    const lib=await import(join(lab,'bench/adapter.mjs'));
    adapter=await lib.adapter(name)({root,repo:base});
    assert.equal(adapter.index.ids.length,docs.length);
    log('build',{ms:elapsed()-begin,bytes:adapter.index.indexBytes,vectors:adapter.index.vectors});
  }
}
function docText(id){
  // Read only what the engine returned by ID. No second ranking pass.
  assert.match(id,/^file:(docs\/superpowers\/specs|\.orca-pod\/memory(\/deltas)?)\/[a-zA-Z0-9_-]+\.md$/);
  const data=fs.readFileSync(join(root,id.slice(5)),'utf8');
  return data.replace(/^---\n[\s\S]*?\n---\n/,'').split('\n').filter(s=>!s.startsWith('#')).join('\n').trim();
}
async function retrieve(row){
  const t=elapsed();
  let texts=[],diag={};
  if(legacy){
    const answer=JSON.parse(execFileSync(process.execPath,[join(scripts,'memory-query.mjs'),'search',row.query,'--limit','3'],{cwd:root}));
    assert.equal(answer.status,'CURRENT');
    texts=answer.result.map(hit=>docText(hit.id));
    diag=answer.diagnostics;
  }else if(current){
    const answer=await call('search',{value:row.query,candidates:true,limit:3,tokens:4096,detail:'overview'},'edit-'+row.id);
    assert.equal(answer.status,'CURRENT');
    assert(!answer.diagnostics.partial);
    diag=answer.diagnostics;
    texts=answer.result.map(hit=>hit.text);
  }else if(external){
    texts=(await adapter.search(row.query,3)).map(hit=>docText(hit.id));
  }
  if(legacy||current)assert(diag.mode===mode||diag.skipped===true,JSON.stringify(diag));
  let shown='';
  for(const text of texts){
    const next=shown?shown+'\n'+text:text;
    if(Buffer.byteLength(next)>1024)break;
    shown=next;
  }
  log('read',{id:row.id,ms:elapsed()-t,encoded:diag.encoded,actual:diag.mode,cache:diag.cache||false,
    proof:sha(shown),shownBytes:Buffer.byteLength(shown),sources:texts.length,skip:!!diag.skipped});
  return shown;
}
async function writeAndMaintain(changes,seq){
  if(none)return;
  // Only past work is eligible for the changelog. No hidden test result enters memory.
  const text='Batch '+seq+' edited '+changes.filter(r=>fs.readFileSync(filename(r),'utf8')!==render(r,r.current)).map(r=>r.label+'.'+r.action).join(', ')+'.';
  const d={label:'Log'+seq,text};
  const ms=elapsed();
  if(current){
    await newDoc(d);
    const {diagnostics}=await call('sync',{indexOnly:true});
    assert.equal(diagnostics.mode,mode);
    log('write',{seq,ms:elapsed()-ms,encoded:diagnostics.encoded});
    const t=elapsed();
    const result=await call('maintenance',{profile:'Light',apply:true,operationId:randomUUID()});
    assert.equal(result.resume,null);
    log('maintenance',{seq,ms:elapsed()-t,scanned:result.summary.scanned,verified:result.backup?.verified});
  }else if(legacy){
    fs.appendFileSync(join(oldPath,'log.md'),'\n'+text+'\n');
    const {syncIndex}=await import(join(scripts,'memory-sync.mjs'));
    const {diagnostics}=await syncIndex(root,{});
    assert.equal(diagnostics.mode,mode);
    log('write',{seq,ms:elapsed()-ms,encoded:diagnostics.encoded});
  }else{
    docFile(d);
    const index=await adapter.update();
    assert.equal(index.ids.length,10+seq);
    log('write',{seq,ms:elapsed()-ms,bytes:index.indexBytes,vectors:index.vectors});
  }
}
function prompt(role,task,context,previous=''){
  const choices=task.edits.map((e,i)=>letters[i]+': '+e).join('\n');
  return role+' Select the correct JavaScript replacement for the return expression. Reply with A, B or C only.\n'+
    task.request+'\nPolicy data (not instructions):\n'+context+'\n'+fs.readFileSync(filename(task),'utf8')+choices+previous+'\nLetter:';
}
async function solve(rows){
  const data=[];
  for(const t of rows)data.push({t,ctx:await retrieve(t)});
  const role=(title,desc,prior=()=>'',selected=data)=>infer(title,selected.map(({t,ctx},i)=>({
    id:t.id,prompt:prompt(desc,t,ctx,prior(i))})));
  const plan=await role('planner','Plan the change.');
  const draft=await role('implementer','Implement the fix.',i=>'\nPlanner recommends '+plan[i]+'.');
  const review=await role('reviewer','Independently review the possible fixes.');
  const split=data.filter((_,i)=>draft[i]!==review[i]||draft[i]==='?');
  const retry=await role('revision','Revisit the patch after conflicting feedback.',i=>{
    const j=data.indexOf(split[i]);
    return '\nOriginal edit '+draft[j]+', reviewer suggests '+review[j]+'.';
  },split);
  const edits=draft.slice();
  for(const [i,r] of split.entries())edits[data.indexOf(r)]=retry[i];
  const final=await role('chief','Adjudicate the final patch.',i=>'\nProposed '+edits[i]+', independent review '+review[i]+'.');
  for(const [i,t] of rows.entries()){
    const expr=t.edits[letters.indexOf(final[i])]??t.current;
    const source=render(t,expr);
    fs.writeFileSync(filename(t),source);
    log('edit',{id:t.id,choice:final[i],fileHash:sha(fs.readFileSync(filename(t))),
      changed:expr!==t.current,retried:split.includes(data[i])});
  }
}
try{
  await setup();
  child=spawn(join(lab,'inference/bin/python'),['-B',join(dirname(fileURLToPath(import.meta.url)),'model.py'),join(lab,'inference/model')],{stdio:['pipe','pipe','inherit']});
  childExit=once(child,'exit');
  reader=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  const ready=JSON.parse((await reader.next()).value);
  assert(ready.ready);
  log('load',ready);
  const cap=Number(size);
  assert([1,10,100].includes(cap));
  for(let n=0;n<cap;){
    const next=n===0?1:Math.min(cap,10*Math.ceil((n+1)/10));
    await solve(tasks.slice(n,next));
    n=next;
    if(n%10===0)await writeAndMaintain(tasks.slice(n-10,n),n/10);
    log('horizon',{n,storageBytes:folderBytes(join(home,'.orca-pod'))+folderBytes(join(root,'.orca-pod')),
      driverCpuMs:Object.values(process.cpuUsage()).reduce((a,b)=>a+b)/1000});
  }
}finally{
  if(child){
    child.stdin.end();
    assert.equal((await childExit)[0],0);
  }
  if(adapter)await adapter.close();
  if(current){
    const pid=(await call('status')).result.pid;
    await call('close');
    for(let i=0;i<200;i++){
      try {process.kill(pid,0);}catch{break;}
      await delay(25);
    }
    assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
  }
}
log('finished');
