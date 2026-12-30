import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deviceInventory, providerOptions} from './memory-devices.mjs';
import {benchmark, cachedBenchmark, compareDevices} from './memory-benchmark.mjs';
import {modelProfile, readSelection, resolveLocalDevice} from './memory-model.mjs';

const windows = () => deviceInventory('win32',()=>[
  {index:0, name:'Integrated adapter'}, {index:2, name:'Discrete adapter'}
]);

// Unit fixtures exercise selection policy only. The optional real E5 tests use
// separate processes and actual hardware for timing and compatibility checks.
function probe(device) {
  const ms = device === 'cpu' ? 100 : device === 'dml:0' ? 98 : 40;
  const row = Array(384).fill(0);
  row[0] = 1;
  return {coldMs:ms, queryMs:ms/10, documentMs:ms/5, peakRssMiB:200, vectors:[row,row]};
}

test('DXGI indices survive filtering and map directly to DirectML options',()=>{
  const {devices} = windows();
  assert.deepEqual(devices.map(d=>d.id),['cpu','dml:0','dml:2']);
  assert.deepEqual(providerOptions(devices[2].id,'win32'),{
    executionProviders:[{name:'dml',deviceId:2},'cpu'],enableMemPattern:false
  });
  for (const id of ['gpu','dml:-1','dml:02','dml:32','coreml']) assert.throws(()=>providerOptions(id,'win32'));
  assert.throws(()=>providerOptions('dml:0','darwin'));
  assert.deepEqual(providerOptions('coreml','darwin').executionProviders,['coreml','cpu']);
  assert.deepEqual(deviceInventory('linux').devices.map(d=>d.id),['cpu']);
  const failed = deviceInventory('win32',()=>{throw new Error('restricted')});
  assert.equal(failed.discoveryFailed,true);
  assert.equal(failed.devices.length,1);
});

test('Auto checks numerical compatibility, handles provider failure and keeps CPU on a near tie',()=>{
  const {devices} = windows();
  assert.equal(compareDevices(devices,probe).device,'dml:2');
  assert.equal(compareDevices(devices.slice(0,2),probe).device,'cpu');
  const result = compareDevices(devices,id=>{
    if (id === 'dml:0') throw new Error('unavailable');
    const data = probe(id);
    if (id === 'dml:2') data.vectors[0][0] = -1;
    return data;
  });
  assert.equal(result.device,'cpu');
  assert.match(result.results[1].error,/unavailable/);
  assert.match(result.results[2].error,/incompatible/);
  assert.throws(()=>compareDevices(devices,()=>({})),/CPU benchmark failed/);
  assert.notEqual(modelProfile(undefined,'dml:2').space,modelProfile().space);
});

test('Auto cache is shared, private, refreshable and invalidated by hardware or malformed results',async t=>{
  const dir = fs.mkdtempSync(join(tmpdir(),'orca-devices-'));
  const old = process.env.ORCA_MODEL_HOME;
  process.env.ORCA_MODEL_HOME = dir;
  t.after(()=>{
    if (old === undefined) delete process.env.ORCA_MODEL_HOME;
    else process.env.ORCA_MODEL_HOME = old;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const inventory = windows();
  let calls = 0;
  const measure = id => { calls++; return probe(id); };
  assert.equal(benchmark(inventory,{probe:measure}).cached,false);
  assert.equal(benchmark(inventory,{probe:measure}).cached,true);
  assert.equal(calls,3);
  assert.equal((await resolveLocalDevice('auto',inventory)).setting.device,'dml:2');
  assert.equal((await resolveLocalDevice('dml:0',inventory)).setting.device,'dml:0');
  assert.equal((await resolveLocalDevice('cpu',inventory)).setting.device,'cpu');
  await assert.rejects(resolveLocalDevice('dml:1',inventory),/unavailable/);
  assert.equal(benchmark(inventory,{probe:measure,refresh:true}).cached,false);
  assert.equal(calls,6);
  assert.equal(readSelection(dir).mode,'basic');
  const cache = join(dir,'device-benchmark-v1.json');
  const raw = fs.readFileSync(cache,'utf8');
  assert.doesNotMatch(raw,/vectors|passage|query: |Integrated adapter/);
  assert.equal(cachedBenchmark(deviceInventory('linux')),null);
  inventory.devices[2].name = 'Another GPU';
  assert.equal(cachedBenchmark(inventory),null);
  fs.writeFileSync(cache,raw.replace('"device":"dml:2"','"device":"cpu"'));
  assert.equal(cachedBenchmark(windows()),null);
  fs.writeFileSync(cache,'{');
  assert.equal(cachedBenchmark(inventory),null);
  assert.equal(benchmark(inventory,{probe:measure}).device,'dml:2');
});
