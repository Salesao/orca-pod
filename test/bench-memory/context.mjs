// Fixed memory packet experiment, separate from uncapped source retrieval.
// The service only sees the question and its token allowance.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
const [name,inputs,out]=process.argv.slice(2);
assert(['basic','local'].includes(name));
const privateHome=mkdtempSync(join(tmpdir(),'pod-context-'));
const project=join(privateHome,'work');
process.env.HOME=privateHome;
process.env.ORCA_SESSION_ID=randomUUID();
const {request}=await import('../../skills/orca-pod/scripts/store/client.mjs');
const send=q=>request(project,q);
const run=f=>JSON.parse(readFileSync(resolve(inputs,f),'utf8'));
const docs=run('corpus.json');
const questions=run('test.json');
const mapping=new Map();
const logs=[];
try{
  mkdirSync(join(project,'docs/superpowers/specs'),{recursive:true});
  await send({command:'init',setting:name==='local'?{mode:'local',device:'cpu',id:'e5-small',preference:'cpu'}:{mode:'basic'},
    profiles:{context:'Custom',customContext:{tokens:16384,agent:4000000,task:16000000}}});
  const data=await send({command:'batch',operationId:randomUUID(),items:docs.map(({id,text})=>{
    assert.match(id,/^file:docs\/superpowers\/specs\/[a-zA-Z0-9_-]+\.md$/);
    const path=id.slice(5);
    writeFileSync(join(project,path),text,{flag:'wx'});
    return {command:'publish',subject:text.split('\n')[0].replace(/^#\s*/,''),text,
            scope:{project:true},kind:'observation',evidence:[{type:'file',method:'observed',path}]};
  })});
  assert.equal(data.items.length,docs.length);
  for(const [i,row] of data.items.entries())mapping.set(row.id,docs[i].id);
  await send({command:'sync',indexOnly:true});
  for(const [i,item] of questions.entries()){
    for(const tokens of [512,1024,2048]){
      const packet=await send({command:'search',value:item.q,limit:10,detail:'overview',tokens});
      const ids=packet.result.map(v=>mapping.get(v.id));
      assert(ids.every(Boolean));
      const bytes=Buffer.byteLength(JSON.stringify(packet));
      assert(bytes<=tokens,JSON.stringify({bytes,tokens,i,keys:Object.keys(packet),budget:packet.budget}));
      logs.push({engine:name,question:item.id,kind:item.kind,group:item.group,tokens,bytes,
        charged:packet.budget?.charged,partial:packet.incomplete,withheld:packet.withhold,
        reason:packet.diagnostics?.reason,ids,all:item.gold.length?item.gold.every(id=>ids.includes(id)):null,
        sufficient:item.gold.length?!packet.withhold&&item.gold.every(id=>ids.includes(id)):null});
    }
  }
  writeFileSync(resolve(out,'context-'+name+'.jsonl'),logs.map(x=>JSON.stringify(x)).join('\n')+'\n',{flag:'wx'});
  for(const n of [512,1024,2048]){
    const rows=logs.filter(x=>x.tokens===n);
    console.log(JSON.stringify({name,n,any:rows.filter(x=>x.ids.length).length,complete:rows.filter(x=>x.all).length,
      sufficient:rows.filter(x=>x.sufficient).length,withheld:rows.filter(x=>x.withheld).length}));
  }
} finally {
  await send({command:'close'}).catch(()=>{});
  await delay(150);
  rmSync(privateHome,{recursive:true});
}
