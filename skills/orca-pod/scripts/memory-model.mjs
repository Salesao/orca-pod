import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { localPath } from './memory-files.mjs';
import { deviceInventory, validDevice } from './memory-devices.mjs';

const [model] = JSON.parse(fs.readFileSync(new URL('./memory-models.json', import.meta.url), 'utf8'));
const digest = value => createHash('sha256').update(value).digest('hex');
const home = () => {
  const dir = process.env.ORCA_MODEL_HOME || path.join(os.homedir(), '.orca-pod', 'models-v1');
  if (!path.isAbsolute(dir)) throw new Error('ORCA_MODEL_HOME must be absolute');
  return dir;
};
const projectPath = root => path.join(home(), 'projects', digest(fs.realpathSync(root)) + '.json');
export {home as modelHome};

export function readSelection(root, binding, {inspectLegacy=false,optional=false}={}) {
  const missing=optional ? undefined : {mode:'basic'};
  let raw;
  try { raw = fs.readFileSync(projectPath(root), 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return missing;
    throw new Error('Cannot read model settings');
  }
  let setting;
  try { setting = JSON.parse(raw); } catch { throw new Error('Invalid model settings'); }
  // A pre-init choice belongs to the original directory. A replacement at
  // the same path must keep the default, even before its first registration.
  if (binding && (!inspectLegacy || setting?.initialBinding) && setting?.initialBinding !== binding) return missing;
  if (setting?.mode === 'basic') return {mode: 'basic'};
  if (setting?.mode === 'local' && setting.id === model.id && validDevice(setting.device ?? 'cpu')) {
    const device = setting.device ?? 'cpu';
    // In 1.4.0 CPU was the only choice. Readers keep using that index until
    // the next authorized setup or sync resolves Auto for the first time.
    const pending = setting.pending === true || (!setting.preference && device === 'cpu');
    return {mode:'local', id:model.id, device, preference:pending || setting.preference === 'auto' ? 'auto' : device,
      ...(pending && {pending:true})};
  }
  if (setting?.mode === 'legacy' || setting?.mode === 'local') {
    return {mode: 'basic', reason: 'Retired search selection. Run orca-pod-memory-migrate to reset it.'};
  }
  throw new Error('Unknown memory mode');
}

export function modelProfile(id = model.id, device = 'cpu') {
  if (id !== model.id || !validDevice(device)) throw new Error('Unsupported embedding profile');
  // Keep the original E5 space so existing verified vectors can be reused.
  const config = {...model, query: 'query: ', document: 'passage: ', normalization: 'L2', device, version: 1};
  return {...config, space: digest(JSON.stringify(config)), directory: path.join(home(), 'models', model.key)};
}

async function verifyFile(directory, {file, bytes, sha256}) {
  let name;
  try { name = localPath(directory, file, {kind: 'file'}); }
  catch { throw new Error('Missing or unsafe model file: ' + file); }
  if (bytes && fs.statSync(name).size !== bytes) throw new Error('Wrong model file size: ' + file);
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(name, { highWaterMark: 1024 * 1024 })) hash.update(chunk);
  if (hash.digest('hex') !== sha256) throw new Error('SHA-256 mismatch: ' + file);
  return name;
}

export async function verifyModel(profile, directory = profile.directory) {
  const file = await verifyFile(directory, profile);
  for (const asset of profile.files) await verifyFile(directory, asset);
  await verifyFile(directory, {file: profile.file + '.thin', sha256: profile.graphSha256});
  return file;
}

export async function openModel(profile) {
  await verifyModel(profile);
  if (!runtimeAvailable()) throw new Error('ONNX runtime unavailable');
  const runtime = await (await import('./memory-model-onnx.mjs')).openONNX(profile, runtimePath());
  let busy = false, closed = false;
  return {
    stats: runtime.stats,
    async encode(text, kind = 'document') {
      if (closed || busy) throw new Error('Embedding session closed or busy');
      if (typeof text !== 'string' || !['document', 'query'].includes(kind)) throw new Error('Invalid embedding input');
      busy = true;
      try { return await runtime.encode(profile[kind] + text, kind); }
      finally { busy = false; }
    },
    async close() {
      if (!closed) {
        closed = true;
        await runtime.close();
      }
    }
  };
}

function runtimePath() {
  return path.join(home(), 'runtime');
}

const runtimeLock = new URL('./memory-model-runtime-lock.json', import.meta.url);
const platforms = ['darwin/arm64', 'linux/arm64', 'linux/x64', 'win32/arm64', 'win32/x64'];
const current = process.platform + '/' + process.arch;
const bindings = 'node_modules/onnxruntime-node/bin/napi-v6';

function runtimeAvailable(directory = runtimePath()) {
  if (!fs.existsSync(path.join(directory, bindings, current, 'onnxruntime_binding.node'))) return false;
  const versions = model.dependencies;
  return Object.entries(versions).every(([name, version]) => {
    try {
      const file = path.join(directory, 'node_modules', name, 'package.json');
      return JSON.parse(fs.readFileSync(file, 'utf8')).version === version;
    } catch { return false; }
  });
}

function installRuntime() {
  if (!platforms.includes(current)) throw new Error('No bundled ONNX runtime for ' + current);
  if (runtimeAvailable()) return;
  if (fs.existsSync(runtimePath())) throw new Error('Incompatible ONNX runtime. Move the runtime directory aside before reinstalling.');
  fs.mkdirSync(home(), {recursive: true, mode: 0o700});
  const staging = fs.mkdtempSync(path.join(home(), '.runtime-'));
  try {
    const lock = fs.readFileSync(runtimeLock);
    fs.writeFileSync(path.join(staging, 'package-lock.json'), lock);
    fs.writeFileSync(path.join(staging, 'package.json'), JSON.stringify(JSON.parse(lock).packages['']));
    const result = spawnSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: staging, shell: process.platform === 'win32', stdio: ['ignore', 2, 2], timeout: 300000
    });
    if (result.status !== 0 || !runtimeAvailable(staging)) throw new Error('ONNX runtime installation failed');
    // The pinned npm archive contains binaries for all of the supported hosts.
    // Prune foreign binaries only inside this newly created staging directory.
    for (const platform of platforms) {
      if (platform !== current) fs.rmSync(path.join(staging, bindings, platform), {recursive: true, force: true});
    }
    fs.renameSync(staging, runtimePath());
  } finally { fs.rmSync(staging, {force: true, recursive: true}); }
}

async function download(profile, asset, target) {
  const url = 'https://huggingface.co/' + profile.repo + '/resolve/' + profile.revision + '/' + asset.file;
  const response = await fetch(url, {signal: AbortSignal.timeout(3600000)});
  if (!response.ok || !response.url.startsWith('https://')) throw new Error('Model download failed: HTTP ' + response.status);
  const output = fs.createWriteStream(target, {flags: 'wx', mode: 0o600});
  await pipeline(response.body, async function* (stream) {
    let count = 0;
    for await (const chunk of stream) {
      count += chunk.byteLength;
      if (count > asset.bytes) throw new Error('Unexpected model download size');
      yield chunk;
    }
  }, output);
}

async function installModel(profile, source) {
  if (!source) installRuntime();
  if (fs.existsSync(profile.directory)) {
    await verifyModel(profile);
    return 'already installed';
  }
  const parent = path.dirname(profile.directory);
  fs.mkdirSync(parent, {recursive: true, mode: 0o700});
  const staging = fs.mkdtempSync(path.join(parent, '.install-'));
  try {
    for (const asset of [profile, ...profile.files]) {
      const target = path.join(staging, asset.file);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      if (source) {
        const file = localPath(source, asset.file, {kind: 'file'});
        if (fs.statSync(file).size !== asset.bytes) throw new Error('Wrong model file size: ' + asset.file);
        fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      } else {
        await download(profile, asset, target);
      }
      await verifyFile(staging, asset);
    }
    if (!runtimeAvailable()) throw new Error('Missing local ONNX runtime. Copy runtime/ or run the runtime command online.');
    const {prepareGraph} = await import('./memory-model-onnx.mjs');
    prepareGraph(profile, staging, runtimePath());
    await verifyFile(staging, {file: profile.file + '.thin', sha256: profile.graphSha256});
    fs.renameSync(staging, profile.directory);
    return 'installed';
  } finally { fs.rmSync(staging, {recursive: true, force: true}); }
}

function removeModel(profile) {
  // Never recursively delete an arbitrary model directory or the import source.
  if (!fs.existsSync(profile.directory)) return;
  localPath(home(), 'models/' + profile.key, {kind: 'directory'});
  const files = [profile.file, ...profile.files.map(f => f.file)];
  files.push(profile.file + '.thin');
  for (const file of files) {
    const target = localPath(profile.directory, file, {kind: 'file', allowMissing: true});
    if (fs.existsSync(target)) fs.unlinkSync(target);
  }
  const directories = [path.join(profile.directory, 'onnx'), profile.directory];
  for (const dir of directories) {
    if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
  }
}

function select(root, setting) {
  const file = projectPath(root);
  fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  const temp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temp, JSON.stringify(setting) + '\n', {flag: 'wx', mode: 0o600});
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, {force: true}); }
  return {...setting, next: 'memory-sync.mjs --index-only'};
}

export function selectBasic(root) {
  return selectMode(root, 'basic');
}

// Cheap setup prefill only. Installation and use still verify every digest.
export function localModelPresent() {
  const profile = modelProfile();
  return runtimeAvailable() && [profile.file, ...profile.files.map(f => f.file), profile.file + '.thin']
    .every(file => fs.existsSync(path.join(profile.directory, file)));
}

export function ensureLocalModel() {
  return installModel(modelProfile());
}

export function modeSetting(mode) {
  if (mode === 'basic') return {mode};
  if (mode === 'local') return {mode, id: model.id, device: 'cpu'};
  throw new Error('Invalid memory mode');
}

export function selectMode(root, mode) {
  return select(root, modeSetting(mode));
}

export function saveSelection(root, setting) {
  if (setting.mode === 'basic') return selectBasic(root);
  if (setting.id !== model.id || !validDevice(setting.device) ||
      ![setting.device,'auto'].includes(setting.preference)) throw new Error('Invalid memory device');
  return select(root, setting);
}

// Only setup and explicit CLI writes may benchmark. Read-only queries always use
// the resolved provider and never discover hardware or modify the shared cache.
export async function resolveLocalDevice(preference = 'auto', inventory) {
  const setting = {...modeSetting('local'), preference};
  if (preference === 'cpu') return {setting};
  inventory ??= deviceInventory();
  if (preference !== 'auto' && !inventory.devices.some(d=>d.id === preference)) {
    throw new Error('Device unavailable. Choose an available device or Auto.');
  }
  const {benchmark, cachedBenchmark, compareDevices} = await import('./memory-benchmark.mjs');
  if (preference === 'auto') {
    const report = benchmark(inventory);
    return {setting:{...setting,device:report.device},benchmark:report,
      ...(inventory.discoveryFailed && {warning:'GPU discovery unavailable. Using CPU.'})};
  }
  // A manual selection overrides the speed comparison, never a failed probe.
  const cached = cachedBenchmark(inventory);
  const checked = cached?.results.find(r=>r.device === preference && !r.error) ??
    compareDevices(inventory.devices.filter(d=>d.id === 'cpu' || d.id === preference)).results[1];
  if (!checked || checked.error) throw new Error('Cannot use ' + preference + ': ' + (checked?.error || 'probe failed'));
  return {setting:{...setting,device:preference}};
}

function list() {
  const {stand, protocol, models} = JSON.parse(fs.readFileSync(new URL('./memory-model-profile.json', import.meta.url), 'utf8'));
  return [{
    ...model, downloadBytes: [model, ...model.files].reduce((n, file) => n + file.bytes, 0),
    bundledPlatforms: platforms, currentPlatform: current,
    installed: fs.existsSync(path.join(modelProfile().directory, model.file)),
    measurements: {stand, protocol, ...models[model.id]}
  }];
}

const usage = [
  'memory-model.mjs status | list | install | runtime | import DIR | remove',
  'memory-model.mjs use basic | use local [auto|cpu|coreml|dml:N]',
  'memory-model.mjs devices | benchmark',
  'Basic is the default. Local AI uses multilingual-e5-small ONNX Q8.',
  'Only runtime and install can download files. Import uses a preinstalled runtime.',
  'Selection is per project. Remove deletes shared model assets, never project memory.',
  'After switching, rebuild with memory-sync.mjs --index-only outside review.'
].join('\n');

async function main([command, id, ...args]) {
  const root = process.cwd();
  async function project() {
    const {resolveProject}=await import('./store/project.mjs');
    return resolveProject(root);
  }
  async function writable() {
    const p=await project();
    if (p.legacy) {
      const {request}=await import('./store/client.mjs');
      if (!p.projectId || (await request(root,{command:'status'})).migrationRequired)
        throw Error('MIGRATION_REQUIRED: run orca-pod-memory-migrate manually');
    }
    return p;
  }
  let selectedProject;
  const publish=async setting=>{
    const p=await writable();
    if(p.binding!==selectedProject.binding) throw Error('Project changed. Select the mode again.');
    if(!p.projectId) {
      select(p.root,{...setting,initialBinding:p.binding});
      return {...setting,next:'memory-init.mjs'};
    }
    const {request}=await import('./store/client.mjs');
    await request(root,{command:'configure',operationId:randomUUID(),setting,expectedBinding:p.binding});
    return {...setting,next:'memory-sync.mjs --index-only'};
  };
  if (!command || command === '--help' || command === 'help') return {usage};
  if (command === 'list' && !id) return list();
  if (command === 'devices' && !id) return deviceInventory();
  if (command === 'benchmark' && !id) {
    await verifyModel(modelProfile());
    const {benchmark} = await import('./memory-benchmark.mjs');
    return benchmark(deviceInventory(),{refresh:true});
  }
  if (command === 'status' && !id) {
    const p=await project();
    const selected = p.projectId ? (await (await import('./store/client.mjs')).request(root,{command:'status'})).result.setting : readSelection(p.root,p.binding,{inspectLegacy:true});
    const status = {selected, home: home(), runtime: runtimeAvailable()};
    if (selected.mode === 'local') {
      const profile = modelProfile(selected.id,selected.device);
      try {
        await verifyModel(profile);
        if (!status.runtime) throw new Error('ONNX runtime unavailable');
        status.assets = 'verified';
        status.space = profile.space;
      } catch (error) {
        status.assets = 'unavailable';
        status.reason = error.message;
      }
    }
    return status;
  }
  if (command === 'runtime' && !id) {
    installRuntime();
    return {runtime: runtimePath()};
  }
  const profile = modelProfile();
  if (command === 'use' && args.length <= 1) {
    selectedProject=await writable();
    if (id === 'basic' && !args.length) return publish({mode:'basic'});
    if (id === 'local' || id === model.id) {
      const preference = args[0] ?? 'auto';
      if (preference !== 'auto' && !validDevice(preference)) throw new Error(usage);
      if (preference === 'auto' && !localModelPresent()) {
        return publish({...modeSetting('local'),preference,pending:true});
      }
      if (preference !== 'cpu') await verifyModel(modelProfile());
      const {setting,...info} = await resolveLocalDevice(preference);
      return {...await publish(setting),...info};
    }
  }
  // Accept the previous explicit E5 spelling in existing scripts.
  if (command === 'import' && !args.length && id) {
    return {id: model.id, status: await installModel(profile, id), revision: profile.revision, license: profile.license};
  }
  if (id === undefined || id === model.id) {
    if ((command === 'install' && !args.length) || (command === 'import' && args.length === 1 && args[0])) {
      return {id: model.id, status: await installModel(profile, args[0]), revision: profile.revision, license: profile.license};
    }
    if (command === 'remove' && !args.length) {
      removeModel(profile);
      return {id: model.id, status: 'removed'};
    }
  }
  throw new Error(usage);
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error('MEMORY MODEL ERROR: ' + error.message); process.exitCode = 1; });
}
