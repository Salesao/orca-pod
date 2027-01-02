import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {startPipelineForm, buildYaml} from './pipeline-form.mjs';
import {memoryReceipt} from './setup-memory.mjs';
import {readSelection} from '../../orca-pod/scripts/memory-model.mjs';
import {request} from '../../orca-pod/scripts/store/client.mjs';

const models = [{program:'claude-code', id:'opus', levels:['high']}];
const role = {provider:'', model:'claude-code:opus', thinking:'high', useSubagents:false, subagents:[]};
const formData = {activeProfile:'main', language:'ru', profiles:[
  {name:'main', defaultProvider:'claude-code', maxSubagents:6, roles:{planner:role, implementer:role}},
]};
const script = fileURLToPath(new URL('./setup-memory.mjs', import.meta.url));
const model = fileURLToPath(new URL('../../orca-pod/scripts/memory-model.mjs', import.meta.url));

function fixture(t) {
  const temp = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'memory form ')));
  const root = join(temp, 'project');
  const home = join(temp, 'weights');
  const old = process.env.ORCA_MODEL_HOME;
  const previousHome=process.env.HOME,previousProfile=process.env.USERPROFILE;
  process.env.HOME=process.env.USERPROFILE=temp;
  process.env.ORCA_MODEL_HOME = home;
  t.after(() => {
    process.env.HOME=previousHome;
    if(previousProfile) process.env.USERPROFILE=previousProfile; else delete process.env.USERPROFILE;
    if (old === undefined) delete process.env.ORCA_MODEL_HOME;
    else process.env.ORCA_MODEL_HOME = old;
    fs.rmSync(temp,{recursive:true, force:true});
  });
  const dir = join(root,'.orca-pod');
  fs.mkdirSync(dir,{recursive:true});
  const targetPath = join(dir,'orca-pod.yaml');
  const index = join(dir,'memory/.index/index.json');
  const run = (file,...args) => spawnSync(process.execPath,[file,...args],{cwd:root, encoding:'utf8'});
  const apply = ({mode, receipt, device}) => run(script,mode,receipt,...(device ? [device] : []));
  const choice = (mode, previous='basic', yaml=buildYaml(formData)) => {
    fs.writeFileSync(targetPath,yaml);
    const current = readSelection(root);
    assert.equal(current.mode,previous);
    return {mode,receipt:memoryReceipt(root,current,mode,yaml)};
  };
  async function open(full = true) {
    const form = await startPipelineForm({memoryRoot:full ? root : undefined, models,targetPath,timeout:15});
    t.after(form.close);
    const {origin,search} = new URL(form.url);
    const data = await (await fetch(origin+'/data'+search)).json();
    const post = (body, route='/generate') => fetch(origin+route+search, {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body),
    });
    return {data,post,result:form.result};
  }
  return {root,home,targetPath,index,run,apply,choice,open};
}

test('full form binds the mode to the saved YAML, outside profiles and role settings', async t => {
  const {open,root,home,index,targetPath,apply} = fixture(t);
  const {data,post,result} = await open();
  assert.equal(data.memory.mode,'basic');
  assert.equal(data.memory.installed,false);
  assert.equal(data.memory.device,'auto');
  assert.equal(data.memory.devices[0].id,'cpu');
  for (const memoryMode of ['legacy','other',null,{},['local']]) {
    assert.equal((await post({...formData,memoryMode})).status,400);
  }
  assert.equal((await post({...formData,memoryMode:'basic'})).status,200);
  const outcome = await result;
  assert.equal(outcome.memory.mode,'basic');
  assert.doesNotMatch(outcome.yaml,/memory|e5-small/);
  assert.equal(fs.existsSync(index),false);
  assert.equal(apply(outcome.memory).status,1);
  fs.writeFileSync(targetPath,outcome.yaml+'# concurrent edit\n');
  assert.match(apply(outcome.memory).stderr,/changed/);
  fs.writeFileSync(targetPath,outcome.yaml);
  assert.match(apply({...outcome.memory,mode:'local'}).stderr,/changed/);
  assert.equal(fs.existsSync(index),false);
  const saved = apply(outcome.memory);
  assert.equal(saved.status,0,saved.stderr);
  assert.equal(JSON.parse(saved.stdout).vectors,0);
  assert.equal(fs.existsSync(index),false);
  assert.equal((await request(root,{command:'status'})).result.schemaVersion,1);
  assert.equal(JSON.parse(apply(outcome.memory).stdout).index,'unchanged');
  assert.equal(fs.existsSync(home),false);
});

test('device choices are restricted to this full form and bound to the exact settings', async t => {
  const {open,home,targetPath,apply,run,root,choice} = fixture(t);
  const {post,result} = await open();
  for (const memoryDevice of [null, [], {}, 'gpu', 'dml:999', 'cpu --help']) {
    assert.equal((await post({...formData,memoryMode:'local',memoryDevice})).status,400);
  }
  assert.equal((await post({...formData,memoryMode:'basic',memoryDevice:'cpu'})).status,400);
  assert.equal((await post({...formData,memoryDevice:'cpu'})).status,400);
  assert.equal((await post({...formData,memoryMode:'local',memoryDevice:'cpu'})).status,200);
  const {memory,yaml,settings} = await result;
  assert.equal(memory.device,'cpu');
  assert.doesNotMatch(yaml+JSON.stringify(settings),/memoryDevice|cpu|e5-small/);
  fs.writeFileSync(targetPath,yaml);
  assert.match(apply({...memory,device:'auto'}).stderr,/changed/);
  assert.match(apply({...memory,device:'dml:999'}).stderr,/unavailable/);
  assert.ok(!fs.existsSync(home));
  assert.equal(run(model,'use','local','cpu').status,0);
  const earlier = choice('basic','local',yaml);
  assert.equal(readSelection(root).preference,'cpu');
  assert.equal(run(model,'use','local','auto').status,0);
  assert.equal(readSelection(root).preference,'auto');
  assert.match(apply(earlier).stderr,/changed/);
  const editor = await open(false);
  assert.equal((await editor.post({...formData,memoryDevice:'auto'})).status,400);
  await editor.post({},'/cancel');
});

test('YAML-only, cancellation and rejected submissions cannot request installation', async t => {
  const {open,home,index} = fixture(t);
  for (const full of [true,false]) {
    const {data,post,result} = await open(full);
    if (!full) assert.equal(data.memory,null);
    assert.equal((await post({...formData, profiles:full ? [] : formData.profiles, memoryMode:'local'})).status,400);
    assert.equal((await post({},'/cancel')).status,200);
    assert.equal((await result).status,'cancelled');
    assert.equal(fs.existsSync(home),false);
    assert.equal(fs.existsSync(index),false);
  }
});

test('local installation failure, invalid profiles and legacy memory leave the prior generation intact', async t => {
  const {root,home,apply,choice}=fixture(t);
  assert.equal(apply(choice('basic')).status,0);
  const before=(await request(root,{command:'status'})).result;
  assert.equal(apply(choice('local','basic','profiles: {}\n')).status,1);
  fs.mkdirSync(join(home,'runtime'),{recursive:true});
  const failed=apply(choice('local'));
  assert.equal(failed.status,1);
  assert.match(failed.stderr,/runtime/i);
  const after=(await request(root,{command:'status'})).result;
  assert.equal(after.event,before.event);
  assert.equal(after.selection,'basic');
  assert.equal(fs.existsSync(join(root,'.orca-pod/memory')),false);
});

test('returning to Basic preserves shared weights and checks concurrent changes', async t => {
  const {open,home,run,apply,choice,root}=fixture(t);
  const stale=choice('basic');
  assert.equal(run(model,'use','local').status,0);
  assert.match(apply(stale).stderr,/changed/);
  const {data,post,result}=await open();
  assert.equal(data.memory.mode,'local');
  assert.equal((await post({...formData,memoryMode:'basic',memoryProfiles:{context:'Custom'}})).status,400);
  const selected={context:'Minimal',resources:'Eco',maintenance:'Deep'};
  await post({...formData,memoryMode:'basic',memoryProfiles:selected});
  const outcome=await result;
  choice('basic','local',outcome.yaml);
  fs.mkdirSync(join(home,'models'),{recursive:true});
  fs.writeFileSync(join(home,'models','keep'),'shared');
  assert.equal(apply(outcome.memory).status,1);
  const applied=run(script,'basic',outcome.memory.receipt,'--profiles',outcome.memory.profileToken);
  assert.equal(applied.status,0,applied.stderr);
  assert.equal(JSON.parse(applied.stdout).profiles.context,'Minimal');
  assert.equal(fs.readFileSync(join(home,'models','keep'),'utf8'),'shared');
  assert.equal(JSON.parse(run(model,'status').stdout).selected.mode,'basic');
  assert.equal(fs.existsSync(join(root,'.orca-pod/memory')),false);
});

test('full setup detects a legacy tree before installing or opening a new store',async t=>{
  const {root,home,apply,choice}=fixture(t);
  fs.mkdirSync(join(root,'.orca-pod/memory'));
  const r=apply(choice('local'));
  assert.equal(r.status,1);
  assert.match(r.stderr,/MIGRATION_REQUIRED/);
  assert.equal(fs.existsSync(home),false);
  assert.equal((await request(root,{command:'status'})).migrationRequired,true);
});

if(process.env.ORCA_TEST_MODELS==='1') test('real E5 setup reuses verified weights and vectors, then switches to Basic',async t=>{
  const assets=process.env.ORCA_MODEL_HOME;
  const {open,home,root,targetPath,apply,choice}=fixture(t);
  fs.mkdirSync(home);
  for(const dir of ['runtime','models/G_E5']) fs.cpSync(join(assets,dir),join(home,dir),{recursive:true,mode:fs.constants.COPYFILE_FICLONE});
  const {data,post,result}=await open();
  assert.equal(data.memory.installed,true);
  await post({...formData,memoryMode:'local'});
  const {memory,yaml}=await result;
  fs.writeFileSync(targetPath,yaml);
  const first=apply(memory);
  assert.equal(first.status,0,first.stderr);
  const initial=JSON.parse(first.stdout);
  assert.equal(initial.benchmark.device,initial.device);
  assert.ok(initial.benchmark.results[0].queryMs>0);
  const asset=join(home,'models/G_E5/onnx/model_quantized.onnx');
  const ino=fs.statSync(asset).ino;
  await request(root,{command:'publish',subject:'Camera',text:'Camera has a local network.',scope:{project:true},evidence:[{source:'test',method:'tested'}],operationId:'fixture'});
  const indexed=await request(root,{command:'sync',indexOnly:true});
  assert.equal(indexed.diagnostics.mode,'local',indexed.diagnostics.reason);
  assert.ok(indexed.diagnostics.encoded>0);
  assert.equal((await request(root,{command:'sync',indexOnly:true})).diagnostics.encoded,0);
  const reopened=await open();
  assert.equal(reopened.data.memory.recommended,initial.device);
  await reopened.post({...formData,memoryMode:'basic'});
  const back=await reopened.result;
  fs.writeFileSync(targetPath,back.yaml);
  assert.equal(apply(back.memory).status,0);
  assert.equal((await request(root,{command:'status'})).result.selection,'basic');
  assert.equal(fs.statSync(asset).ino,ino);
});

test('unchanged mode cannot authorize overwriting concurrent profile changes',async t=>{
  const {root,open,apply,choice,run,targetPath}=fixture(t);
  assert.equal(apply(choice('basic')).status,0);
  const {post,result}=await open();
  assert.equal((await post({...formData,memoryMode:'basic',memoryProfiles:{context:'Minimal'}})).status,200);
  const {yaml,memory}=await result;
  fs.writeFileSync(targetPath,yaml);
  const setting={mode:'basic'};
  await request(root,{command:'configure',operationId:'parallel',setting,profiles:{context:'Extended'}});
  const stale=run(script,'basic',memory.receipt,'--profiles',memory.profileToken);
  assert.match(stale.stderr,/changed/);
  await assert.rejects(request(root,{command:'configure',operationId:'stale',setting,expectedProfiles:{context:'Balanced'}}),/changed/);
  assert.equal((await request(root,{command:'status'})).result.profiles.context,'Extended');
});

test('a submitted setup receipt cannot configure a replacement at the same path',async t=>{
  const {root,open,apply,targetPath}=fixture(t);
  const {post,result}=await open();
  // Form data belongs to the original directory, even if replaced before POST.
  fs.renameSync(root,root+' before');
  fs.mkdirSync(join(root,'.orca-pod'),{recursive:true});
  assert.equal((await post({...formData,memoryMode:'basic'})).status,200);
  const {yaml,memory}=await result;
  fs.writeFileSync(targetPath,yaml);
  const stale=apply(memory);
  assert.match(stale.stderr,/changed/);
  assert.equal((await request(root,{command:'status'})).status,'new');
});
