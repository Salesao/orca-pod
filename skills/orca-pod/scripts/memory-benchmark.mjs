// Fixed texts only. Never send project data to a benchmark or store its vectors.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {deviceInventory, hardwareKey} from './memory-devices.mjs';
import {modelProfile, openModel, modelHome} from './memory-model.mjs';

const file = fileURLToPath(import.meta.url);
const version = 1;
const query = 'Where is the project configuration saved?';
const passage = 'The project stores its configuration and review history in a local directory. ' +
  'Choose a profile before starting the next task. The index is updated only after the new configuration has passed validation.';
const median = values => values.sort((a,b) => a-b)[1];
const round = value => Math.round(value * 100) / 100;

async function measure(device) {
  const started = performance.now();
  const model = await openModel(modelProfile(undefined,device));
  try {
    const encode = (text,kind) => model.encode(text,kind);
    const probe = await encode(query,'query');
    const coldMs = performance.now() - started;
    const doc = await encode(passage,'document');
    const queries = [], documents = [];
    for (let i=0; i<3; i++) {
      const t = performance.now();
      await encode(query,'query');
      const u = performance.now();
      await encode(passage,'document');
      queries.push(u-t);
      documents.push(performance.now()-u);
    }
    return {coldMs:round(coldMs), queryMs:round(median(queries)), documentMs:round(median(documents)),
      peakRssMiB:round(process.resourceUsage().maxRSS / 1024), vectors:[[...probe],[...doc]]};
  } finally { await model.close(); }
}

function probeDevice(device) {
  // Isolate driver crashes and bound the whole probe, including native initialization.
  const child = spawnSync(process.execPath,[file,'--probe',device],{
    cwd:modelHome(), encoding:'utf8', windowsHide:true, timeout:15000, killSignal:'SIGKILL', maxBuffer:1024*1024
  });
  if (child.error?.code === 'ETIMEDOUT') throw new Error('Benchmark timeout');
  if (child.status !== 0) throw new Error('E5 probe failed');
  return JSON.parse(child.stdout);
}

function comparable(values, reference, dimensions) {
  return Array.isArray(values) && values.length === 2 && values.every((row,i) => {
    if (!Array.isArray(row) || row.length !== dimensions || !row.every(Number.isFinite)) return false;
    const norm = Math.hypot(...row);
    return Math.abs(norm - 1) < 0.001 && (!reference || row.reduce((sum,x,j)=>sum+x*reference[i][j],0) >= 0.99);
  });
}

function validMetrics(row) {
  return ['coldMs','queryMs','documentMs','peakRssMiB'].every(k => Number.isFinite(row[k]) && row[k] > 0);
}

// One fresh CLI query plus a short incremental sync. Keep the CPU on a near-tie.
export function bestDevice(rows) {
  const score = r => r.coldMs + 8*r.documentMs + r.queryMs;
  const cpu = rows.find(row=>row.device==='cpu' && validMetrics(row));
  if (!cpu) throw new Error('CPU benchmark unavailable');
  const ranked = rows.filter(validMetrics).sort((a,b)=>score(a)-score(b));
  if (score(ranked[0]) >= score(cpu)*0.9) return 'cpu';
  return ranked.filter(row=>score(row) <= score(ranked[0])*1.05 && score(row) < score(cpu)*0.9)
    .sort((a,b)=>a.peakRssMiB-b.peakRssMiB)[0].device;
}

export function compareDevices(devices, probe = probeDevice) {
  const results = [];
  let reference;
  for (const {id} of devices) {
    try {
      const {vectors,coldMs,queryMs,documentMs,peakRssMiB} = probe(id);
      const row = {device:id,coldMs,queryMs,documentMs,peakRssMiB};
      if (!validMetrics(row) || !comparable(vectors,reference,modelProfile().dimensions)) {
        throw new Error('Invalid timings or incompatible E5 embeddings');
      }
      if (id === 'cpu') reference = vectors;
      results.push(row);
    } catch (error) {
      if (id === 'cpu') throw new Error('CPU benchmark failed: ' + error.message);
      results.push({device:id,error:error.message});
    }
  }
  return {device:bestDevice(results),results};
}

const cacheFile = () => path.join(modelHome(),'device-benchmark-v1.json');
export function cachedBenchmark(inventory) {
  try {
    const cache = JSON.parse(fs.readFileSync(cacheFile(),'utf8'));
    if (cache.version !== version || cache.hardware !== hardwareKey(inventory) ||
        cache.model !== modelProfile().space || cache.results.length !== inventory.devices.length ||
        !inventory.devices.every(({id},i) => {
          const row = cache.results[i];
          return row.device === id && (validMetrics(row) || (id !== 'cpu' && typeof row.error === 'string'));
        }) || cache.device !== bestDevice(cache.results)) return null;
    return {device:cache.device, results:cache.results, cached:true};
  } catch { return null; }
}

export function benchmark(inventory = deviceInventory(), {refresh=false, probe=probeDevice} = {}) {
  const prior = !refresh && cachedBenchmark(inventory);
  if (prior) return prior;
  const result = compareDevices(inventory.devices,probe);
  if (!inventory.discoveryFailed) {
    const file = cacheFile(), tmp = file + '.' + randomUUID();
    try {
      fs.writeFileSync(tmp,JSON.stringify({version,hardware:hardwareKey(inventory),model:modelProfile().space,...result})+'\n',
        {flag:'wx',mode:0o600});
      fs.renameSync(tmp,file);
    } finally { fs.rmSync(tmp,{force:true}); }
  }
  return {...result,cached:false};
}

if (process.argv[2] === '--probe' && fs.realpathSync(process.argv[1]) === file) {
  try { console.log(JSON.stringify(await measure(process.argv[3]))); }
  catch { process.exitCode = 1; }
}
