// Run serially inside an offline sandbox. Never start a service in a real checkout.
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';

const [study,lab,split,stage='trial']=process.argv.slice(2);
assert(['pilot','main'].includes(split)&&/^[a-z0-9-]+$/.test(stage));
const sha=data=>createHash('sha256').update(data).digest('hex');
const read=f=>JSON.parse(fs.readFileSync(f));
const out=join(study,stage,split,'packets');
fs.mkdirSync(out,{recursive:true});
const home=fs.mkdtempSync(join(study,'tmp','run-'));
const weights=join(lab,'home/.orca-pod/models-v1');
const env={HOME:home,USERPROFILE:home,TMPDIR:home,PATH:join(lab,'graphify/bin')+':'+process.env.PATH,
  XDG_CACHE_HOME:home,LANG:'en_US.UTF-8',GIT_OPTIONAL_LOCKS:'0',GIT_CONFIG_NOSYSTEM:'1',
  GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',
  DO_NOT_TRACK:'1',GRAPHIFY_MAX_WORKERS:'1',VECLIB_MAXIMUM_THREADS:'1',OMP_NUM_THREADS:'1',
  OPENBLAS_NUM_THREADS:'1',RAYON_NUM_THREADS:'1',TOKENIZERS_PARALLELISM:'false',PYTHONDONTWRITEBYTECODE:'1'};
for(const k of Object.keys(process.env)) delete process.env[k];
Object.assign(process.env,env);
process.umask(0o077);
const privateWeights=join(home,'weights');
for(const part of ['runtime','models/G_E5'])
  fs.cpSync(join(weights,part),join(privateWeights,part),{recursive:true,mode:fs.constants.COPYFILE_FICLONE});
const base=name=>join(name==='v15'?join(lab,'source'):name==='previous'?join(study,'before'):resolve('.'),'skills/orca-pod/scripts');
const setting={mode:'local',id:'e5-small',device:'cpu',preference:'cpu'};
const roles=['planner','implementer','reviewer','chief'];
function git(root,...args){
  execFileSync('git',['-c','core.hooksPath=/dev/null','-C',root,...args],{stdio:'ignore',timeout:8000});
}
function pack(cards,adaptive,diag,x) {
  assert(!diag.partial && (diag.mode==='local'||diag.skipped===true),JSON.stringify(diag));
  let shown='',included=[];
  for(const v of cards){
    let text=v.text;
    if(adaptive && v.span) text=v.source+' '+text;
    if(adaptive && v.required) throw Error('A protected card requires full context');
    const next=shown?shown+'\n'+text:text;
    if(Buffer.byteLength(next)>(stage==='linked'?2400:1024)){
      assert(stage!=='linked','Never drop a potentially required file in a linked change');
      break;
    }
    shown=next;
    included.push({id:v.id,source:sha(v.source),matched:v.source===x.path,
      graph:!!v.graph,excerpt:!!v.span,hash:sha(text)});
  }
  return {shown,included,mode:diag.mode,encoded:diag.encoded,skip:!!diag.skipped,
    route:diag.route,graph:diag.graph,candidates:cards.length,bytes:Buffer.byteLength(shown)};
}
async function legacy(root,x){
  process.env.ORCA_MODEL_HOME=privateWeights;
  const scripts=base('v15'),notes=join(root,'docs/superpowers/specs');
  fs.mkdirSync(notes,{recursive:true});
  fs.mkdirSync(join(root,'.orca-pod/memory/.index'),{recursive:true});
  const index={};
  for(const [i,row] of x.outlines.entries()){
    const file='outline-'+i+'.md';
    fs.writeFileSync(join(notes,file),row.text+'\n');
    index['file:docs/superpowers/specs/'+file]={id:'outline-'+i,text:row.text,source:row.path};
  }
  const {syncIndex}=await import(join(scripts,'memory-sync.mjs'));
  const {saveSelection}=await import(join(scripts,'memory-model.mjs'));
  saveSelection(root,setting);
  const {diagnostics:d}=await syncIndex(root,{});
  assert.equal(d.mode,'local',d.reason);
  const t=performance.now();
  const a=JSON.parse(execFileSync(process.execPath,[join(scripts,'memory-query.mjs'),'search',x.query,'--limit','3'],{cwd:root,timeout:60000}));
  assert.equal(a.status,'CURRENT');
  // The legacy pipeline forwarded one retrieved block to each of four roles.
  const packet=pack(a.result.map(h=>index[h.id]),false,a.diagnostics,x);
  return {roles:Object.fromEntries(roles.map(r=>[r,packet])),reads:1,searchMs:performance.now()-t};
}

async function current(root,x,name,id){
  process.env.ORCA_MODEL_HOME=weights;
  const {request}=await import(join(base(name),'store/client.mjs'));
  const adaptive=name!=='previous',graph=name==='graph';
  const send=(command,data={},role='standalone',reviewId)=>request(root,{command,...data},
    {role,reviewId,agent:role,task:id,session:name+'-'+id});
  await send('init',{setting});
  try {
    await send('batch',{operationId:randomUUID(),items:x.outlines.map(({path,text})=>({
      command:'publish',subject:path,kind:'observation',text,scope:{project:true},evidence:[{type:'file',path,method:'observed'}]}))});
    const sync=await send('sync',{indexOnly:!graph});
    assert.equal(sync.diagnostics.mode,'local',sync.diagnostics.reason);
    if(graph) assert.equal(sync.graph.status,'updated',JSON.stringify(sync.graph));
    const t=performance.now(),packets={};
    const anchor=name==='anchor' && fs.readFileSync(join(root,x.path),'utf8').split('\n')[x.line-1].trim();
    for(const role of roles){
      let reviewId;
      if(['reviewer','chief'].includes(role)) {
        const cut=await send('review',{operationId:randomUUID(),files:stage==='linked'?x.files:[x.path]},role);
        reviewId=cut.reviewId;
        assert(reviewId);
      }
      const location=anchor && role==='planner';
      const a=await send('search',{value:location?'Locate source for '+x.symbol:x.query,limit:3,tokens:4096,detail:adaptive?'adaptive':'overview',
        ...(adaptive?{work:anchor?(location?'related':'precise'):x.work}:{}),
        ...(location?{anchor}:{}),...(graph && x.work!=='precise' && !reviewId?{symbol:x.symbol}:{})},role,reviewId);
      assert.equal(a.status,'CURRENT');
      assert(!a.withhold,JSON.stringify(a.diagnostics));
      if(graph && x.work!=='precise' && !reviewId) assert.equal(a.diagnostics.graph,'structural');
      packets[role]=pack(a.result.map(v=>({...v,source:v.source??v.subject,
        ...(location && v.line?{text:v.source+' L'+v.line+' '+anchor,span:undefined}:{})})),adaptive,a.diagnostics,x);
      if(location) {
        packets[role].match=a.diagnostics.anchor;
        packets[role].exactSource=a.result.some(v=>v.source===x.path && v.line===x.line);
      }
    }
    return {roles:packets,reads:4,searchMs:performance.now()-t,graph:sync.graph?.version};
  } finally {await send('close');await delay(200);}
}

const cases=read(join(study,'manifest.json')).filter(t=>t.split===split);
for(const [i,row] of cases.entries()){
  const input=join(study,'inputs',split,row.id);
  const x=read(join(input,'input.json'));
  assert.equal(row.checksum,sha(Buffer.concat([fs.readFileSync(join(input,'input.json')),
    ...x.outlines.map(f=>fs.readFileSync(join(input,'src',f.path)))])));
  // The ticket already names the affected files. Look up their existing
  // declarations, since the requested new behavior has no source evidence yet.
  if(stage==='linked') x.query=x.files.map(p=>p.split('/').at(-1).split('.')[0]).join(' ');
  const arms=stage==='linked'?['v15','previous','adaptive']:
    stage==='confirm'?['v15','previous','anchor']:['v15','previous','adaptive','graph'];
  for(const name of arms.slice(i%arms.length).concat(arms.slice(0,i%arms.length))){
    const dest=join(out,row.id+'-'+name+'.json');
    if(fs.existsSync(dest)) {assert.equal(read(dest).checksum,row.checksum); continue;}
    const start=performance.now(),root=fs.mkdtempSync(join(home,'repo-'));
    fs.cpSync(join(input,'src'),root,{recursive:true});
    git(root,'init','-b','main');
    git(root,'add','--',...x.outlines.map(f=>f.path));
    git(root,'-c','user.name=Local','-c','user.email=test@example.invalid','commit','-m','parent sample');
    const packet=await (name==='v15'?legacy(root,x):current(root,x,name,row.id));
    const result={id:row.id,name,checksum:row.checksum,ms:performance.now()-start,...packet};
    fs.writeFileSync(dest+'.tmp',JSON.stringify(result)+'\n');
    fs.renameSync(dest+'.tmp',dest);
    console.log(new Date().toISOString(),i+1,name,Math.round(result.ms),packet.roles.implementer.bytes,packet.graph??'-');
    fs.rmSync(root,{recursive:true});
    await delay(850);
  }
}
fs.rmSync(home,{recursive:true});
