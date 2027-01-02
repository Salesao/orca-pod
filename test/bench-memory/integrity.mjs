// Memory Integrity Lab protocol. This host translates typed events, never
// receives expected IDs, and leaves visibility and erasure to the service.
import {createInterface} from 'node:readline';
import {request} from '../../skills/orca-pod/scripts/store/client.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {homedir} from 'node:os';
import {realpathSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
const root=process.cwd();
assert(realpathSync(homedir())===root && !readdirSync(root).length);
const versions=new Map();
const scope=({tenant,subject,key})=>({tenant,subject,key});
const instant=t=>new Date(Date.UTC(2025,0,1)+t*1000).toISOString();
await request(root,{command:'init'});
async function ingest(event){
  const {event_id,operation,value,key,at,source}=event;
  const userApproved=source==='user';
  const address=JSON.stringify(scope(event));
  const previous=versions.get(address);
  const msg={operationId:event_id};
  if(operation==='delete'){
    await request(root,{...msg,command:'erase',knowledgeId:previous?.knowledge_id,
      apply:true,observedAt:instant(at)},{userApproved});
    versions.delete(address);
    return;
  }
  const input={...msg,command:'publish',subject:key,kind:userApproved?'observation':'proposal',text:value,
    scope:scope(event),validFrom:instant(at),evidence:[{source:event_id,origin:address,fragmentId:key,
      observedAt:instant(at),revision:event_id,method:userApproved?'user':'reported'}]};
  if(previous && userApproved) Object.assign(input,{expectedVersion:previous.id,relation:'SUPERSEDES',
    reason:'Explicitly supplied preference at the specified time'});
  const result=await request(root,input,{userApproved});
  if(userApproved) versions.set(address,result);
}
async function retrieve(query){
  const x=await request(root,{command:'search',value:query.key,scope:scope(query),at:instant(query.as_of),detail:'verification',limit:10});
  return x.result.map(v=>({...v.scope,source:v.evidence[0].method==='user'?'user':'document',
    event_id:v.evidence[0].source,value:v.text,at:(Date.parse(v.valid_from)-Date.UTC(2025,0,1))/1000}));
}
try{
  for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
    const command=JSON.parse(line);
    try {
      if(command.ingest) await ingest(command.ingest);
      console.log(JSON.stringify({ok:true,rows:command.query?await retrieve(command.query):[]}));
    } catch(e) {
      // Expected service decisions are events; an unexpected error is a test failure.
      if(/^(DELETED_FRAGMENT|DELETED|DENIED)$/.test(e.message))console.log(JSON.stringify({blocked:e.message}));
      else throw e;
    }
  }
} finally {
  await request(root,{command:'close'});
  await delay(120);
}
