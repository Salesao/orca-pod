// Supplementary F09 storage costs. No agent or model output enters this driver.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {request} from '../../skills/orca-pod/scripts/store/client.mjs';

const [profile,mode,baseline] = process.argv.slice(2);
const home=fs.realpathSync(process.cwd());
assert(home===fs.realpathSync(process.env.HOME) && !fs.readdirSync(home).length);
assert(['new','migration'].includes(profile) && ['basic','local'].includes(mode));
const {docs,task}=JSON.parse(fs.readFileSync(0,'utf8'));
const root=join(home,'mobile');
fs.mkdirSync(root);
const setting=mode==='local'?{mode,id:'e5-small',preference:'cpu',device:'cpu'}:{mode};
const call=(command,data={})=>request(root,{command,...data},{session:'one',task:'storage',role:'standalone'});
const metrics=[];
const bytes=path=>fs.readdirSync(path,{withFileTypes:true}).reduce((total,entry)=>{
  const file=join(path,entry.name);
  return total+(entry.isDirectory()?bytes(file):entry.isFile()?fs.statSync(file).size:0);
},0);
const stage=async(name,fn)=>{
  const before=performance.now();
  const result=await fn();
  metrics.push({name,ms:performance.now()-before,...result});
};
const publish=(subject,text,operationId)=>call('publish',{operationId,subject,text,
  kind:'observation',scope:{project:true},evidence:[{source:subject,method:'observed'}]});
if(profile==='migration'){
  const source=join(baseline,'skills/orca-pod/scripts');
  const {memoryTemplates}=await import(join(source,'memory-format.mjs'));
  const {saveSelection}=await import(join(source,'memory-model.mjs'));
  const {syncIndex}=await import(join(source,'memory-sync.mjs'));
  const installed=process.env.ORCA_MODEL_HOME;
  process.env.ORCA_MODEL_HOME=join(home,'model');
  if(mode==='local') for(const part of ['runtime','models/G_E5'])
    fs.cpSync(join(installed,part),join(home,'model',part),{recursive:true,mode:fs.constants.COPYFILE_FICLONE});
  for(const name of ['.index','records','deltas']) fs.mkdirSync(join(root,'.orca-pod/memory',name),{recursive:true});
  for(const [name,text] of memoryTemplates('2026-01-03T00:00:00.000Z')) fs.writeFileSync(join(root,name),text);
  for(const doc of docs) fs.appendFileSync(join(root,'.orca-pod/memory/activeContext.md'),'\n'+doc.text);
  saveSelection(root,setting);
  await stage('legacy-setup',async()=>{
    const res=await syncIndex(root,{});
    assert.equal(res.diagnostics.mode,mode);
    return {encoded:res.diagnostics.encoded};
  });
}
try{
  await stage(profile,async()=>{
    if(profile==='migration'){
      const migrated=await call('migrate',{apply:true});
      assert.equal(migrated.phase,'complete');
      assert.equal(migrated.diagnostics[0].mode,mode);
      return {items:migrated.imported,diagnostics:migrated.diagnostics};
    }
    await call('init',{setting});
    for(const [i,d] of docs.entries()) await publish(d.text.split('\n')[0].slice(2),d.text,'create-'+i);
    const {diagnostics}=await call('sync',{indexOnly:true});
    assert.equal(diagnostics.mode,mode);
    return {items:docs.length,diagnostics};
  });
  const start=performance.now();
  for(let i=1;i<=100;i++) {
    await stage('read',async()=>{
      const res=await request(root,{command:'search',value:task,candidates:true,limit:3,detail:'ids'},
        {session:'one',task:'task-'+i,role:'standalone'});
      assert.equal(res.diagnostics.mode,mode,res.diagnostics.reason);
      assert(res.result.length>0);
      return {i,hits:res.result.length,cache:!!res.diagnostics.cache,encoded:res.diagnostics.encoded};
    });
    if(i%10===0){
      await stage('write',async()=>{
        await publish('release-'+i,'Release '+i+' passed smoke verification.','publish-'+i);
        const {diagnostics}=await call('sync',{indexOnly:true});
        assert.equal(diagnostics.mode,mode);
        return {i,encoded:diagnostics.encoded};
      });
      await stage('maintenance',async()=>{
        const res=await call('maintenance',{profile:'Light',apply:true,operationId:'maintain-'+i});
        assert.equal(res.resume,null);
        return {i,verified:res.backup?.verified,operations:res.summary.operations,inspected:res.summary.scanned};
      });
    }
    if([1,10,100].includes(i)) {
      metrics.push({name:'horizon',i,ms:performance.now()-start,bytes:bytes(join(home,'.orca-pod'))});
    }
  }
  console.log(JSON.stringify({profile,mode,metrics}));
} finally {
  await call('close');
  await delay(120);
}
