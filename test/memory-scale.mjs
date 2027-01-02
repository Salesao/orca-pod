// Reproducible service exercise. Synthetic terms and values vary by component and case.
import {request} from '../skills/orca-pod/scripts/store/client.mjs';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,statSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
const base=mkdtempSync(join(tmpdir(),'pod-scale-'));
process.env.HOME=process.env.USERPROFILE=base;
const root=join(base,'project');
mkdirSync(root);
const run=(q,opts)=>request(root,q,opts);
const size=p=>statSync(p).isDirectory()?readdirSync(p).reduce((n,f)=>n+size(join(p,f)),0):statSync(p).size;
const mode=process.argv[3]||'basic';
const profile={context:'Custom',customContext:{tokens:1024,agent:4000000,task:16000000},resources:'Balanced'};
const subjects=['ledger','account','photo','cache','job','device','calendar','view','transfer','storage','telemetry','file','settings','resource','release','privacy','network','agent','clock','locale'];
const actions=['retain','index','validate','display','translate','isolate','expire','compress','compare','queue','submit','process','invalidate','schedule'];
const constraints=['stable snapshots','background updates','cold starts','offline transitions','partial writes','client upgrades','manual overrides','branch changes','stale dependencies','test builds'];
function item(i,edit=false){
  const symbol=subjects[i%subjects.length]+'Policy_'+i;
  const text='For '+constraints[(i*43)%constraints.length]+', '+actions[Math.floor(i/31)%actions.length]+' '+subjects[Math.floor(i/127)%subjects.length]+' under '+symbol+' with a maximum of '+(i*53%1173+(edit?1:0))+' items on '+['desktop','Android','iOS','watchOS'][i%4]+'.';
  return {command:'publish',subject:symbol,text,scope:{component:subjects[i%subjects.length]},evidence:[{source:'fixture-'+i,method:'tested',revision:edit?'r2':'r1'}]};
}
let count=0;
const times=[];
async function measure(operation,fn,extras={}){
  const t=performance.now();
  try {
    const r=await fn();
    const ms=performance.now()-t;
    const status=(await run({command:'status'})).result;
    const rss=Number(execFileSync('ps',['-o','rss=','-p',String(status.pid)],{encoding:'utf8'}).trim());
    console.log(JSON.stringify({operation,mode,count,ms,ownerKiB:rss,bytes:size(join(base,'.orca-pod')),event:status.event,versions:status.sources,diagnostics:r?.diagnostics,...extras}));
    return r;
  }catch(e){console.log(JSON.stringify({operation,count,error:e.message,ms:performance.now()-t}));throw e;}
}
try {
  await measure('init',()=>run({command:'init',setting:mode==='basic'?{mode}:{mode,id:'e5-small',preference:'cpu',device:'cpu'},profiles:profile}));
  await measure('empty',()=>run({command:'search',value:'noSuchSetting'}));
  for(const n of [1000,10000,100000].filter(n=>n<=Number(process.argv[2]||100000))) {
    const sampled=[];
    await measure('populate',async()=>{
      while(count<n){
        const items=Array.from({length:Math.min(1000,n-count)},(_,i)=>item(count+i));
        const result=await run({command:'batch',operationId:randomUUID(),items});
        for(let i=0;i<items.length;i+=100) sampled.push({...result.items[i],i:i+count});
        count+=items.length;
      }
    });
    for(const agents of [1,3,5,10]) {
      const expected=item(n-1).subject;
      await measure('parallel',async()=>{
        const rows=await Promise.all(Array.from({length:agents},async(_,i)=>{
          const t=performance.now();
          const r=await run({command:'search',value:expected,detail:'ids'},{agent:'agent'+i,session:'session'+i%2});
          times.push(performance.now()-t);
          return r;
        }));
        assert.ok(rows[0].result.length);
        for(const row of rows) assert.deepEqual(row.result,rows[0].result);
        return rows[0];
      },{agents,times});
      times.length=0;
    }
    for(const phase of ['cold','warm']) {
      const row=await measure('natural',()=>run({command:'search',value:'offline transitions on watchOS devices',detail:'ids'}),{phase});
      assert.ok(row.result.length);
    }
    await measure('edit',()=>run({command:'batch',operationId:randomUUID(),items:sampled.map(({i,id})=>({...item(i,true),expectedVersion:id,relation:'SUPERSEDES',reason:'Revised limit'}))}),{edited:sampled.length});
    await measure('light',()=>run({command:'maintenance',profile:'Light',apply:true,operationId:randomUUID()}));
    await measure('integrity',()=>run({command:'lint'}));
    if(process.argv.includes('--delete')) await measure('delete',()=>run({command:'erase',knowledgeIds:sampled.map(x=>x.knowledge_id),apply:true,operationId:randomUUID()},{userApproved:true}),{deleted:sampled.length});
  }
} finally {
  await run({command:'close'}).catch(()=>{});
  await new Promise(resolve=>setTimeout(resolve,300));
  rmSync(base,{recursive:true,force:true});
}
