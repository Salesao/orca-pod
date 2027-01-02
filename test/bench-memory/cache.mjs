// Device-independent cold/start/reuse path. Each trial owns its private HOME.
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
const [inputs,mode,resources]=process.argv.slice(2);
assert(['basic','local'].includes(mode));
const temp=mkdtempSync(join(tmpdir(),'pod-reuse-'));
process.env.HOME=temp;
const root=join(temp,'work');
mkdirSync(root);
const {request}=await import('../../skills/orca-pod/scripts/store/client.mjs');
const {profileDefaults}=await import('../../skills/orca-pod/scripts/store/search-profiles.mjs');
const profiles=resources==='Custom'?{resources,customResources:{...profileDefaults.resources.Balanced,cacheMiB:0}}:{resources};
const read=file=>JSON.parse(readFileSync(join(inputs,file),'utf8'));
const docs=read('corpus.json').slice(0,15);
const queries=read('dev.json');
const send=q=>request(root,q);
const measure=async(label,q)=>{
  const t=performance.now();
  const response=await send(q);
  const ms=performance.now()-t;
  const d=response.diagnostics??{};
  console.log(JSON.stringify({profile:resources,mode,label,ms,actual:d.mode,encoded:d.encoded,cache:d.cache,
    reason:d.reason,calls:d.session,queue:d.queueMs,startup:d.startupMs,compute:d.computeMs,workerRSS:d.rssMiB,
    vectors:d.vectors,coverage:d.chunks,charged:response.budget?.charged}));
  if(mode==='basic')assert(!d.encoded && !d.session);
  return response;
};
try{
  await measure('init',{command:'init',setting:mode==='local'?{mode,id:'e5-small',preference:'cpu',device:'cpu'}:{mode},profiles});
  await measure('empty',{command:'status'});
  const batch=docs.map(({id,text},i)=>{
    const path='fact-'+i+'.md';
    writeFileSync(join(root,path),text);
    return {command:'publish',subject:text.split('\n')[0],text,scope:{project:true},evidence:[{type:'file',method:'observed',path}]};
  });
  await measure('write',{command:'batch',operationId:randomUUID(),items:batch});
  await measure('index',{command:'sync',indexOnly:true});
  const repeat=await measure('unchanged',{command:'sync',indexOnly:true});
  assert.equal(repeat.diagnostics.encoded,0);
  for(const [label,i] of [['first',0],['warm',1],['repeat',0],['repeat',1],['repeat',0]]){
    const row=await measure(label,{command:'search',value:queries[i].q,detail:'ids',limit:10});
    if(label==='repeat' && resources!=='Custom')assert(row.diagnostics.cache);
    if(resources==='Custom')assert(!row.diagnostics.cache);
  }
  if(resources==='Eco'){
    await delay(5500);
    await measure('afterIdle',{command:'search',value:queries[3].q,detail:'ids',limit:10});
  }
} finally{
  await send({command:'close'}).catch(()=>{});
  await delay(200);
  rmSync(temp,{recursive:true});
}
