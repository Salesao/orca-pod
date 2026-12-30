#!/usr/bin/env node
// Full setup only. The browser hands the selection to the same agent that
// saves the YAML. A stale form must not start a download or switch worktrees.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {configLocation, projectLocation} from '../../orca-pod/scripts/config-location.mjs';
import {listProfiles, parsePipelineYaml} from '../../orca-pod/scripts/pipeline-config.mjs';
import {acquireMemoryLock, projectRoot, readLocalFile} from '../../orca-pod/scripts/memory-files.mjs';
import {ensureLocalModel, localModelPresent, modeSetting, readSelection, selectMode} from '../../orca-pod/scripts/memory-model.mjs';

export function memoryPrefill(root) {
  return {mode: readSelection(root).mode, installed: localModelPresent()};
}

// A consistency check, not an authorization token. Bind the mode to the
// exact saved YAML and the original selection, even with a shared config.
export function memoryReceipt(root, previous, mode, yaml) {
  return createHash('sha256').update(JSON.stringify([projectRoot(root), previous, mode, yaml])).digest('hex');
}

function checkSaved(location, mode, receipt) {
  const {worktreeRoot, worktreePath, mainRoot, activePath} = location;
  const configRoot = activePath === worktreePath ? worktreeRoot : mainRoot;
  const yaml = readLocalFile(configRoot, '.orca-pod/orca-pod.yaml').toString('utf8');
  const current = readSelection(worktreeRoot);
  if (memoryReceipt(worktreeRoot, current.mode, mode, yaml) !== receipt) {
    throw new Error('Project, saved YAML or memory selection changed. Reopen setup.');
  }
  const {profiles} = listProfiles(parsePipelineYaml(yaml));
  if (!profiles.length || profiles.some(p => !p.valid)) throw new Error('Invalid saved profiles');
  return current;
}

export async function applySetupMemory(cwd, mode, receipt) {
  const setting = modeSetting(mode);
  const locate = () => configLocation(projectLocation(cwd));
  const location = locate();
  const root = projectRoot(location.worktreeRoot);
  const previous = checkSaved(location, mode, receipt);
  const {initMemory} = await import('../../orca-pod/scripts/memory-init.mjs');
  const {validateMemory} = await import('../../orca-pod/scripts/memory-format.mjs');
  const {syncIndex} = await import('../../orca-pod/scripts/memory-sync.mjs');
  initMemory(root);
  const lock = acquireMemoryLock(root);
  try {
    const {errors, warnings} = validateMemory(root);
    if (errors.length) throw new Error(errors.map(e => e.path + ' ' + e.message).join('\n'));
    const beforePublish = () => checkSaved(locate(), mode, receipt);
    beforePublish();
    const model = mode === 'local' ? await ensureLocalModel() : undefined;
    const {changed, diagnostics} = await syncIndex(root, {setup: {setting, beforePublish}});
    if (previous.mode !== mode || previous.reason) selectMode(root, mode);
    return {status: 'ready', mode, model, warnings: warnings.length, index: changed ? 'updated' : 'unchanged',
      vectors: diagnostics.vectors, encoded: diagnostics.encoded};
  } finally { lock.release(); }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [mode, receipt, ...extra] = process.argv.slice(2);
    if (extra.length || !/^[0-9a-f]{64}$/.test(receipt ?? '')) {
      throw new Error('Usage: setup-memory.mjs basic|local <receipt from submitted setup>');
    }
    console.log(JSON.stringify(await applySetupMemory(process.cwd(), mode, receipt)));
  } catch (error) {
    console.error('MEMORY SETUP ERROR: ' + error.message);
    process.exitCode = 1;
  }
}
