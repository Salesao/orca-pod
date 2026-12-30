#!/usr/bin/env node
import fs from 'node:fs';
import {projectRoot, localPath, acquireMemoryLock} from '../../orca-pod/scripts/memory-files.mjs';
import {validateMemory} from '../../orca-pod/scripts/memory-format.mjs';
import {buildIndex, collectCorpus, readIndex} from '../../orca-pod/scripts/memory-index.mjs';
import {readSelection, selectBasic} from '../../orca-pod/scripts/memory-model.mjs';
import {publishIndex, retiredFiles} from '../../orca-pod/scripts/memory-vectors.mjs';
import {mergeInstructions, publishInstructions} from '../../orca-pod-setup/scripts/ensure-project-instructions.mjs';

const usage = 'Usage: migrate.mjs [--preview | --apply]';

async function migrate(root, apply) {
  localPath(root, '.orca-pod/memory', {kind: 'directory'});
  const lock = apply ? acquireMemoryLock(root) : null;
  try {
    const setting = readSelection(root);
    if (setting.mode === 'local') throw new Error('Local AI is already selected. Switch to Basic explicitly before migrating.');
    const agents = localPath(root, 'AGENTS.md', {kind: 'file', allowMissing: true});
    const expected = fs.existsSync(agents) ? fs.readFileSync(agents) : null;
    let next;
    try { next = mergeInstructions(expected); }
    catch (error) {
      if (apply || !error.message.startsWith('Manual edits')) throw error;
      return {operation: 'preview', blocked: true, reason: 'Manual edits in project-memory block',
        diff: mergeInstructions(expected, {preview: true})};
    }
    const dir = localPath(root, '.orca-pod/memory/.index', {kind: 'directory', allowMissing: true});
    const file = localPath(root, '.orca-pod/memory/.index/index.json', {kind: 'file', allowMissing: true});
    const {errors, warnings, records} = validateMemory(root);
    const problems = errors.filter(e => e.path !== '.orca-pod/memory/.index' || fs.existsSync(dir));
    if (problems.length) throw new Error(problems.map(e => e.path + ' ' + e.message).join('\n'));
    let previous = null;
    if (fs.existsSync(file)) {
      try { previous = readIndex(root); }
      catch { /* Invalid derived data is rebuilt from the validated originals. */ }
    }
    const index = buildIndex(collectCorpus(root), previous);
    const update = index !== previous || !!previous?.vectors;
    const cleanup = retiredFiles(root);
    const summary = {
      operation: apply ? 'apply' : 'preview', mode: 'basic', from: previous?.schemaVersion ?? null,
      to: index.schemaVersion, sources: index.sources.length, records: records.length,
      warnings: warnings.length, resetSelection: !!setting.reason, dropVectors: !!previous?.vectors || cleanup.some(name => name.endsWith('.f32')),
      retiredFiles: cleanup,
      index: update ? 'rebuild' : 'unchanged',
      instructions: expected?.equals(next) ? 'unchanged' : expected ? 'update' : 'create'
    };
    if (!apply) return {...summary, diff: mergeInstructions(expected, {preview: true})};
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, {mode: 0o700});
    if (update || cleanup.length) await publishIndex(root, index, previous, {dropVectors: true});
    if (setting.reason) selectBasic(root);
    publishInstructions({cwd: root, expected, next});
    return summary;
  } finally { lock?.release(); }
}

try {
  const [flag = '--preview', ...extra] = process.argv.slice(2);
  if (flag === '--help') console.log(usage);
  else {
    if (extra.length || !['--preview', '--apply'].includes(flag)) throw new Error(usage);
    console.log(JSON.stringify(await migrate(projectRoot(process.cwd()), flag === '--apply'), null, 2));
  }
} catch (error) {
  console.error('MEMORY MIGRATION ERROR: ' + error.message);
  process.exitCode = 1;
}
