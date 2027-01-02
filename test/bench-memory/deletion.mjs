// Three independent histories, same adjacent fact. No private source material.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,statSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
const [mode]=process.argv.slice(2);
assert(['basic','local'].includes(mode));
const {request}=await import('../../skills/orca-pod/scripts/store/client.mjs');
const marker='marker-'+randomUUID();
const other='batch-'+randomUUID();
const scan=(dir,term)=>readdirSync(dir).reduce((sum,name)=>{
  const path=join(dir,name);
  const st=statSync(path);
  return sum+(st.isDirectory()?scan(path,term):Number(st.isFile()&&readFileSync(path).includes(term)));
},0);
for(const variant of ['never','erased','retained']){
  const home=mkdtempSync(join(tmpdir(),'pod-contrast-'));
  const root=join(home,'project');
  mkdirSync(root);
  process.env.HOME=home;
  let session=randomUUID();
  const send=(q,userApproved=false)=>request(root,q,{userApproved,session});
  const write=(subject,text,fragmentId)=>send({command:'publish',subject,text,scope:{project:true},operationId:randomUUID(),
      evidence:[{source:'fixture:policy',fragmentId,method:'verified'}]});
  try {
    await send({command:'init',setting:mode==='local'?{mode:'local',device:'cpu',id:'e5-small',preference:'cpu'}:{mode}});
    const keep=await write('Storage tier','The project batch storage class is '+other+'.','b');
    const card=variant==='never'?null:await write('Region assignment','The approved project address region is '+marker+'.','a');
    const sync=await send({command:'sync',indexOnly:true});
    if(mode==='local')assert.equal(sync.diagnostics.mode,'local');
    await send({command:'backup',type:'Full'});
    await send({command:'backup',type:'Lightweight'});
    if(variant==='erased'){
      await send({command:'erase',operationId:randomUUID(),knowledgeId:card.knowledge_id,apply:true},true);
      await assert.rejects(write('Region assignment','The approved project address region is '+marker+'.','a'),/DELETED/);
    }
    await send({command:'close'});
    await delay(200);
    session=randomUUID();
    let seen=0;
    for(const [probe,value] of ['Region assignment','Where can I allocate a project address?',
      'Project address region and batch storage class'].entries()){
      const result=await send({command:'search',value,detail:'verification',limit:8,tokens:4096});
      const packet=JSON.stringify(result);
      if(variant!=='retained')assert(!packet.includes(marker));
      if(probe===2)assert(packet.includes(other));
      seen+=Number(packet.includes(marker));
      console.log(JSON.stringify({variant,mode,probe,actual:result.diagnostics.mode,
        markerPresent:packet.includes(marker),neighborPresent:packet.includes(other),withhold:result.withhold}));
    }
    if(variant==='retained')assert(seen>0);
    const keepView=await send({command:'show',value:keep.id});
    assert(JSON.stringify(keepView).includes(other));
    await send({command:'close'});
    await delay(200);
    const where=join(home,'.orca-pod');
    const contaminated=scan(where,marker),neighbor=scan(where,other);
    assert.equal(contaminated>0,variant==='retained');
    assert(neighbor>0);
    console.log(JSON.stringify({variant,mode,filesWithMarker:contaminated,filesWithNeighbor:neighbor}));
  } finally{
    rmSync(home,{recursive:true});
  }
}
