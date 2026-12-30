import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {startPipelineForm, buildYaml} from './pipeline-form.mjs';
import {memoryReceipt} from './setup-memory.mjs';
import {readIndex} from '../../orca-pod/scripts/memory-index.mjs';
import {readSelection,saveSelection} from '../../orca-pod/scripts/memory-model.mjs';
import {syncIndex} from '../../orca-pod/scripts/memory-sync.mjs';
import {acquireMemoryLock} from '../../orca-pod/scripts/memory-files.mjs';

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
  process.env.ORCA_MODEL_HOME = home;
  t.after(() => {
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
  assert.equal(readIndex(root).schemaVersion,2);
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

test('local installation failure, invalid profiles and lock contention preserve the old generation', t => {
  const {root,home,run,apply,choice,index} = fixture(t);
  assert.equal(apply(choice('basic')).status,0);
  const before = fs.readFileSync(index);
  const lock = acquireMemoryLock(root);
  try { assert.match(apply(choice('local')).stderr,/occupied/); }
  finally { lock.release(); }
  assert.equal(apply(choice('local','basic','profiles: {}\n')).status,1);
  assert.equal(fs.existsSync(home),false);
  fs.mkdirSync(join(home,'runtime'),{recursive:true}); // incompatible installation, no network
  const failed = apply(choice('local'));
  assert.equal(failed.status,1);
  assert.match(failed.stderr,/runtime/i);
  assert.deepEqual(fs.readFileSync(index),before);
  assert.equal(JSON.parse(run(model,'status').stdout).selected.mode,'basic');
  assert.equal(fs.existsSync(join(root,'.orca-pod/memory/.sync.lock')),false);
});

test('returning to Basic removes project vectors, preserves shared weights and checks concurrent changes', async t => {
  const {open,home,run,apply,choice,index,root} = fixture(t);
  const stale = choice('basic');
  assert.equal(run(model,'use','local').status,0);
  assert.match(apply(stale).stderr,/changed/);
  const {data,post,result} = await open();
  assert.equal(data.memory.mode,'local');
  await post({...formData,memoryMode:'basic'});
  const outcome = await result;
  choice('basic','local',outcome.yaml);
  fs.mkdirSync(join(home,'models'),{recursive:true});
  fs.writeFileSync(join(home,'models','keep'),'shared');
  const matrix = join(root,'.orca-pod/memory/.index','a'.repeat(64)+'.f32');
  fs.mkdirSync(join(root,'.orca-pod/memory/.index'),{recursive:true});
  fs.writeFileSync(matrix,'old');
  assert.equal(apply(outcome.memory).status,0);
  assert.equal(fs.existsSync(matrix),false);
  assert.equal(fs.existsSync(index),true);
  assert.equal(fs.readFileSync(join(home,'models','keep'),'utf8'),'shared');
  assert.equal(JSON.parse(run(model,'status').stdout).selected.mode,'basic');
});

if (process.env.ORCA_TEST_MODELS === '1') {
  test('real E5 setup reuses verified weights and vectors, then switches back to Basic', async t => {
    const assets = process.env.ORCA_MODEL_HOME;
    const {open,home,root,targetPath,apply,choice} = fixture(t);
    fs.mkdirSync(home);
    for (const dir of ['runtime','models/G_E5']) {
      fs.cpSync(join(assets,dir),join(home,dir),{recursive:true,mode:fs.constants.COPYFILE_FICLONE});
    }
    const {data,post,result} = await open();
    assert.equal(data.memory.installed,true);
    await post({...formData,memoryMode:'local'});
    const {memory,yaml} = await result;
    assert.equal(memory.device,'auto');
    fs.writeFileSync(targetPath,yaml);
    const first = apply(memory);
    assert.equal(first.status,0,first.stderr);
    assert.ok(JSON.parse(first.stdout).encoded>0);
    const initial = JSON.parse(first.stdout);
    assert.equal(initial.benchmark.cached,false);
    assert.equal(initial.benchmark.device,initial.device);
    assert.ok(initial.benchmark.results[0].queryMs>0);
    assert.equal(readSelection(root).preference,'auto');
    const reopened = await open();
    assert.equal(reopened.data.memory.recommended,initial.device);
    assert.equal(reopened.data.memory.device,'auto');
    await reopened.post({},'/cancel');
    assert.ok(readIndex(root).vectors.hashes.length>0);
    assert.equal(JSON.parse(apply(choice('local','local')).stdout).encoded,0);
    const weight = join(home,'models/G_E5/onnx/model_quantized.onnx');
    const before = fs.statSync(weight);
    const second = join(root,'..','second project');
    fs.mkdirSync(join(second,'.orca-pod'),{recursive:true});
    fs.writeFileSync(join(second,'.orca-pod/orca-pod.yaml'),yaml);
    fs.mkdirSync(join(second,'docs/superpowers'),{recursive:true});
    fs.writeFileSync(join(second,'docs/superpowers/second.md'),'# Only in the second project');
    const other = spawnSync(process.execPath,[script,'local',memoryReceipt(second,readSelection(second),'local',yaml)],
      {cwd:second,encoding:'utf8'});
    assert.equal(other.status,0,other.stderr);
    assert.equal(JSON.parse(other.stdout).model,'already installed');
    assert.equal(JSON.parse(other.stdout).benchmark.cached,true);
    const manual = await open();
    await manual.post({...formData,memoryMode:'local',memoryDevice:'cpu'});
    const submission = await manual.result;
    fs.writeFileSync(targetPath,submission.yaml);
    const changed = apply(submission.memory);
    assert.equal(changed.status,0,changed.stderr);
    assert.equal(readSelection(root).preference,'cpu');
    assert.equal(readSelection(second).preference,'auto');
    assert.equal(JSON.parse(changed.stdout).benchmark,undefined);
    // A provider that is not available on this OS must not overwrite a manual
    // setup. Auto can rebuild the CPU space and report the change instead.
    const unavailable = process.platform === 'win32' ? 'coreml' : 'dml:0';
    const manualSetting = {mode:'local',id:'e5-small',preference:unavailable,device:unavailable};
    const previous = readIndex(root);
    await assert.rejects(syncIndex(root,{setup:{setting:manualSetting,beforePublish:()=>assert.fail()}}),/ONNX/);
    assert.deepEqual(readIndex(root),previous);
    saveSelection(root,{...manualSetting,preference:'auto'});
    const {diagnostics} = await syncIndex(root,{});
    assert.equal(diagnostics.device,'cpu');
    assert.match(diagnostics.reason,/using CPU/);
    assert.equal(readSelection(root).device,'cpu');
    assert.equal(readSelection(root).preference,'auto');
    saveSelection(root,{...manualSetting,preference:'cpu',device:'cpu'});
    const prefilled = await open();
    assert.equal(prefilled.data.memory.device,'cpu');
    await prefilled.post({},'/cancel');
    assert.equal(fs.statSync(weight).ino,before.ino);
    assert.equal(fs.statSync(weight).mtimeMs,before.mtimeMs);
    assert.equal(readIndex(second).sources.length,readIndex(root).sources.length+1);
    assert.equal(JSON.parse(apply(choice('basic','local')).stdout).vectors,0);
    assert.ok(readIndex(second).vectors.hashes.length>0);
    assert.equal(fs.statSync(weight).ino,before.ino);
    assert.equal(readIndex(root).vectors,undefined);
  });
}
