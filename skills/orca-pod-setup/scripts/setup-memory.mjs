#!/usr/bin/env node
// Full setup only. The browser hands the selection to the same agent that
// saves the YAML. A stale form must not start a download or switch worktrees.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {configLocation, projectLocation} from '../../orca-pod/scripts/config-location.mjs';
import {listProfiles, parsePipelineYaml} from '../../orca-pod/scripts/pipeline-config.mjs';
import {acquireMemoryLock, projectRoot, readLocalFile} from '../../orca-pod/scripts/memory-files.mjs';
import {ensureLocalModel, localModelPresent, modeSetting, readSelection, resolveLocalDevice, saveSelection} from '../../orca-pod/scripts/memory-model.mjs';
import {deviceInventory, hardwareKey} from '../../orca-pod/scripts/memory-devices.mjs';
import {cachedBenchmark} from '../../orca-pod/scripts/memory-benchmark.mjs';

export function memoryPrefill(root) {
  const current = readSelection(root);
  const inventory = deviceInventory();
  const cached = cachedBenchmark(inventory);
  return {current, inventory, data:{
    mode:current.mode, installed:localModelPresent(), device:current.preference ?? 'auto',
    devices:inventory.devices.map(({id,name})=>({id,name})), discoveryFailed:inventory.discoveryFailed,
    recommended:cached?.device, selected:current.pending ? undefined : current.device
  }};
}

// A consistency check, not an authorization token. Bind the mode to the
// exact saved YAML and the original selection, even with a shared config.
export function memoryReceipt(root, previous, mode, yaml, device = mode === 'local' ? 'auto' : undefined, inventory) {
  const hardware = device?.startsWith('dml:') ? hardwareKey(inventory) : null;
  return createHash('sha256').update(JSON.stringify([projectRoot(root), previous, mode, yaml, device, hardware])).digest('hex');
}

function checkSaved(location, mode, receipt, device, inventory) {
  const {worktreeRoot, worktreePath, mainRoot, activePath} = location;
  const configRoot = activePath === worktreePath ? worktreeRoot : mainRoot;
  const yaml = readLocalFile(configRoot, '.orca-pod/orca-pod.yaml').toString('utf8');
  const current = readSelection(worktreeRoot);
  if (memoryReceipt(worktreeRoot, current, mode, yaml, device, inventory) !== receipt) {
    throw new Error('Project, saved YAML or memory selection changed. Reopen setup.');
  }
  const {profiles} = listProfiles(parsePipelineYaml(yaml));
  if (!profiles.length || profiles.some(p => !p.valid)) throw new Error('Invalid saved profiles');
  return current;
}

export async function applySetupMemory(cwd, mode, receipt, device = mode === 'local' ? 'auto' : undefined) {
  const initial = modeSetting(mode);
  const inventory = mode === 'local' ? deviceInventory() : null;
  if (mode === 'basic' ? device !== undefined : device !== 'auto' && !inventory.devices.some(d=>d.id===device)) {
    throw new Error('Invalid or unavailable memory device. Reopen setup.');
  }
  const locate = () => configLocation(projectLocation(cwd));
  const location = locate();
  const root = projectRoot(location.worktreeRoot);
  const previous = checkSaved(location, mode, receipt, device, inventory);
  const {initMemory} = await import('../../orca-pod/scripts/memory-init.mjs');
  const {validateMemory} = await import('../../orca-pod/scripts/memory-format.mjs');
  const {syncIndex} = await import('../../orca-pod/scripts/memory-sync.mjs');
  initMemory(root);
  const lock = acquireMemoryLock(root);
  try {
    const {errors, warnings} = validateMemory(root);
    if (errors.length) throw new Error(errors.map(e => e.path + ' ' + e.message).join('\n'));
    const beforePublish = () => checkSaved(locate(), mode, receipt, device, inventory);
    beforePublish();
    const model = mode === 'local' ? await ensureLocalModel() : undefined;
    const {setting, ...info} = mode === 'local' ? await resolveLocalDevice(device, inventory) : {setting:initial};
    const {changed, diagnostics} = await syncIndex(root, {setup: {setting, beforePublish}});
    if (diagnostics.device) setting.device = diagnostics.device;
    if (diagnostics.reason) info.warning = diagnostics.reason;
    if (JSON.stringify(previous) !== JSON.stringify(setting)) saveSelection(root, setting);
    return {status: 'ready', mode, model, device:setting.device, preference:setting.preference, ...info,
      warnings: warnings.length, index: changed ? 'updated' : 'unchanged',
      vectors: diagnostics.vectors, encoded: diagnostics.encoded};
  } finally { lock.release(); }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [mode, receipt, device, ...extra] = process.argv.slice(2);
    if (extra.length || !/^[0-9a-f]{64}$/.test(receipt ?? '')) {
      throw new Error('Usage: setup-memory.mjs basic|local <receipt from submitted setup> [device]');
    }
    console.log(JSON.stringify(await applySetupMemory(process.cwd(), mode, receipt, device)));
  } catch (error) {
    console.error('MEMORY SETUP ERROR: ' + error.message);
    process.exitCode = 1;
  }
}
