// Run only via measure.py, from a new scratch home, against prepared public
// documents. The evaluator supplies just corpus bytes, IDs and questions.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync,fork} from 'node:child_process';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const [name,lab,source]=process.argv.slice(2);
const {HOME}=process.env;
assert(HOME && fs.realpathSync(HOME)===fs.realpathSync('.') && fs.readdirSync(HOME).length===0,'new scratch home required');
const payload=JSON.parse(fs.readFileSync(0,'utf8'));
const {docs,questions,mixed,client}=payload;
const local=['v15-local','new-local','new-always','new-off','Q1'].includes(name);
const mode=local?'local':'basic';
const setting=local?{mode,id:'e5-small',preference:'cpu',device:'cpu'}:{mode};
const profiles={context:'Custom',customContext:{tokens:16384,agent:4000000,task:16000000}};
const old=name.startsWith('v15-');
const log=x=>console.log(JSON.stringify(x));
const root=join(HOME,'project');
const path=id=>{assert.match(id,/^file:docs\/superpowers\/specs\/[a-zA-Z0-9_-]+\.md$/);return join(root,id.slice(5));};
fs.mkdirSync(join(root,'docs/superpowers/specs'),{recursive:true});
function stage({id,text,day}){
  fs.writeFileSync(path(id),text);
  const time=Date.UTC(2025,0,day)/1000;
  fs.utimesSync(path(id),time,time);
}
for(const doc of docs) stage(doc);
const bytes=dir=>fs.existsSync(dir)?fs.readdirSync(dir,{withFileTypes:true}).reduce((n,e)=>{
  const p=join(dir,e.name); return n+(e.isDirectory()?bytes(p):e.isFile()?fs.statSync(p).size:0);
},0):0;
const before=bytes(root);
const ids=new Map(), latest=new Map();
const hash=value=>createHash('sha256').update(value).digest('hex');
const fingerprint=docs=>hash(JSON.stringify(docs.map(({id,text})=>[id,hash(text)])));
const record=(q,result)=>({ids:result.result.map(x=>old?x.id:ids.get(x.id)),
  diagnostics:result.diagnostics,incomplete:result.incomplete,withhold:result.withhold,budget:result.budget,
  responseBytes:Buffer.byteLength(JSON.stringify(result))});
let engine;
function cli(script,q){
  const stdout=execFileSync(process.execPath,[script,'search',q,'--limit','10'],{cwd:root,maxBuffer:4<<20});
  return record(q,JSON.parse(stdout));
}
async function legacy(){
  const base=resolve(source,'skills/orca-pod/scripts');
  const {syncIndex}=await import(join(base,'memory-sync.mjs'));
  const {readIndex}=await import(join(base,'memory-index.mjs'));
  const {saveSelection,modelHome}=await import(join(base,'memory-model.mjs'));
  // Old saveSelection writes next to the model. Isolate that writable area.
  const assets=process.env.ORCA_MODEL_HOME;
  process.env.ORCA_MODEL_HOME=join(HOME,'model');
  if(local)for(const dir of ['runtime','models/G_E5'])
    fs.cpSync(join(assets,dir),join(modelHome(),dir),{recursive:true,mode:fs.constants.COPYFILE_FICLONE});
  fs.mkdirSync(join(root,'.orca-pod/memory/.index'),{recursive:true});
  saveSelection(root,setting);
  async function sync(){
    const {diagnostics}=await syncIndex(root,{});
    assert.equal(diagnostics.mode,mode,diagnostics.reason);
    return {diagnostics,indexed:readIndex(root).sources.map(s=>s.id)};
  }
  return {start:sync,sync,update:sync,search:q=>cli(join(base,'memory-query.mjs'),q),close:()=>{}};
}
async function current(){
  const module=await import('../../skills/orca-pod/scripts/store/client.mjs');
  const send=(q,authority)=>module.request(root,q,authority);
  async function publish(doc,previous){
    const value=await send({command:'publish',subject:doc.text.split('\n')[0].replace(/^#\s*/,''),kind:'observation',
      text:doc.text,scope:{project:true},evidence:[{type:'file',path:doc.id.slice(5),method:'observed'}],
      operationId:randomUUID(),...(previous?{expectedVersion:previous.id,relation:'SUPERSEDES',reason:'Changed source document'}:{})});
    assert(value.id && value.knowledge_id);
    assert(!ids.has(value.id));
    ids.set(value.id,doc.id);latest.set(doc.id,value);
  }
  async function sync(){
    const data=await send({command:'sync',all:true,indexOnly:true,operationId:randomUUID()});
    const status=await send({command:'status'});
    const {schemaVersion,sources,vectors,profiles,setting}=status.result;
    assert.equal(sources>=latest.size,true);
    if(local) assert(vectors>=latest.size,'incomplete E5 index');
    return {diagnostics:data.diagnostics??data.result??data,status:{schemaVersion,sources,vectors,profiles,setting},
      indexed:[...latest.keys()]};
  }
  return {
    async start(){
      await send({command:'init',setting,profiles});
      if(payload.batch){
        const items=docs.map(doc=>({command:'publish',subject:doc.text.split('\n')[0].replace(/^#\s*/,''),
          kind:'observation',text:doc.text,scope:{project:true},
          evidence:[{type:'file',method:'observed',path:doc.id.slice(5)}]}));
        for(let i=0;i<items.length;i+=40){
          const response=await send({command:'batch',operationId:randomUUID(),items:items.slice(i,i+40)});
          response.items.forEach((value,j)=>{
            assert(value.id && value.knowledge_id);
            ids.set(value.id,docs[i+j].id);
            latest.set(docs[i+j].id,value);
          });
        }
      } else for(const doc of docs) await publish(doc);
      return sync();
    },
    sync,
    async update(doc,op){
      if(op==='delete'){
        const removed=await send({command:'erase',knowledgeId:latest.get(doc.id).knowledge_id,apply:true,
          operationId:randomUUID()},{userApproved:true});
        latest.delete(doc.id);
        return {...await sync(),erased:removed.status??removed.completed??null};
      }
      await publish(doc,latest.get(doc.id));
      return sync();
    },
    async search(q){
      if(client==='cli')return cli(fileURLToPath(new URL('../../skills/orca-pod/scripts/memory-query.mjs',import.meta.url)),q);
      return record(q,await send({command:'search',value:q,limit:10,detail:'ids',vector:name==='new-always'?'always':name==='new-off'?'off':'adaptive'}));
    },
    close:()=>send({command:'close'})
  };
}
async function outside(){
  const {adapter}=await import(join(lab,'adapter.mjs'));
  let active;
  const normalized=r=>({indexed:r.ids,indexBytes:r.indexBytes,version:r.version,chunks:r.chunks,vectors:r.vectors});
  const update=async()=>normalized(await active.update());
  return {
    async start(){active=await adapter(name)({root,repo:source});return normalized(active.index);},
    sync:update,update,
    async search(q){
      const hits=client==='cli'?await new Promise((resolve,reject)=>{
        const child=fork(fileURLToPath(new URL('./public-client.mjs',import.meta.url)),[],{silent:true,timeout:30000});
        let buffer='';
        child.stdout.setEncoding('utf8').on('data',chunk=>{buffer+=chunk;});
        child.on('message',async msg=>{
          try{ child.send(await active.search(msg.value,10)); }
          catch(error){child.kill();reject(error);}
        });
        child.once('error',reject);
        child.once('close',code=>{
          if(code!==0) return reject(new Error('Client failed'));
          try{resolve(JSON.parse(buffer));}catch(e){reject(e);}
        });
        child.send(q);
      }):await active.search(q,10);
      return {ids:hits.map(x=>x.id),responseBytes:Buffer.byteLength(JSON.stringify(hits))};
    },
    close:()=>active?.close()
  };
}
let sequence=0;
const present=new Set(docs.map(x=>x.id));
async function timed(op,key,fn) {
  const started=performance.now(),cpu=process.cpuUsage();
  const data=await fn();
  const ms=performance.now()-started,used=process.cpuUsage(cpu);
  if(data.ids)assert(data.ids.every(id=>present.has(id)),'unmapped or retired source');
  if(data.indexed) {
    assert.deepEqual(new Set(data.indexed),present);
    data.indexed=data.indexed.length;
  }
  log({sequence:sequence++,op,key,ms,driverCpuMs:(used.user+used.system)/1000,...data});
}
try{
  engine=old?await legacy():name.startsWith('new-')?await current():await outside();
  await timed('build',fingerprint(docs),engine.start);
  if(mixed)await timed('sync','unchanged',engine.sync);
  const inserted=[];
  for(const [i,item] of questions.entries()){
    await timed('query',i,()=>engine.search(item.q));
    if(!mixed || (i+1)%10)continue;
    const j=(i+1)/10;
    const doc={id:'file:docs/superpowers/specs/update'+j+'.md',day:20+j,text:'# Export policy '+j+'\n\nRetain '+(j+4)+' compressed files for mobile profile '+j+'.\n'};
    async function mutate(op,d){
      await timed(op,d.id,async()=>{
        if(op==='delete'){fs.unlinkSync(path(d.id));present.delete(d.id);}
        else{stage(d);present.add(d.id);}
        return engine.update(d,op);
      });
    }
    await mutate('add',doc); inserted.push(doc);
    if(!(j%2))await mutate('edit',{...inserted[j-2],day:20+j,text:inserted[j-2].text+'Use a checksum before packaging.\n'});
    if(!(j%5))await mutate('delete',inserted[j-3]);
  }
  log({op:'disk',before,sourceAndIndex:bytes(root),storage:bytes(join(HOME,'.orca-pod'))});
} finally {
  await engine?.close();
  await delay(120);
}
