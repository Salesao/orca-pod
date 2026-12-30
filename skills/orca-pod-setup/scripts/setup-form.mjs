#!/usr/bin/env node
// Standalone runner of the orca-pod setup form for agents without the Pi tool
// (Claude Code, Codex). Collects model catalogs of the enabled agents (Pi via `pi --list-models`,
// Claude Code, Codex), opens the same browser form, waits for Submit/Cancel/timeout and prints exactly
// one JSON result line to stdout. Diagnostics, catalog sources and the URL go to stderr.
// Does not write orca-pod.yaml: the agent saves it by the orca-pod-setup skill.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expectedPipelineSkill, findPipelineSkill, PIPELINE_MISSING } from './pipeline-skill.mjs';

// pipeline-form.mjs, catalogs.mjs and config-location.mjs take modules of the sibling skill orca-pod, so they
// are loaded dynamically and only after findPipelineSkill: a static import without the sibling fails with
// ERR_MODULE_NOT_FOUND before any code runs. Filled in by loadSiblingModules().
let startPipelineForm;
let discoverCatalogs;
let ENABLED_PROGRAMS;
let KNOWN_PROGRAMS;
let configLocation;
let projectLocation;
let migrateLegacyConfig;
let migrationText;
let upgradeProfiles;

async function loadSiblingModules(pipelineSkill) {
  const [form, catalogs, location, upgrade] = await Promise.all([
    import('./pipeline-form.mjs'),
    import('./catalogs.mjs'),
    import(pathToFileURL(path.join(pipelineSkill, 'scripts', 'config-location.mjs')).href),
    import(pathToFileURL(path.join(pipelineSkill, 'scripts', 'profile-upgrade.mjs')).href),
  ]);
  ({ startPipelineForm } = form);
  ({ upgradeProfiles } = upgrade);
  ({ discoverCatalogs, ENABLED_PROGRAMS, KNOWN_PROGRAMS } = catalogs);
  ({ configLocation, projectLocation, migrateLegacyConfig, migrationText } = location);
}

function parseArgs(argv) {
  const options = { timeout: 900, open: true, formOnly: false, currentYamlFile: null, programs: ENABLED_PROGRAMS };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--timeout' && index + 1 < argv.length) options.timeout = Number(argv[++index]);
    else if (arg === '--no-open') options.open = false;
    else if (arg === '--form-only') options.formOnly = true;
    else if (arg === '--programs' && index + 1 < argv.length) options.programs = argv[++index].split(',').map((p) => p.trim()).filter(Boolean);
    else if (arg === '--current-yaml-file' && index + 1 < argv.length) options.currentYamlFile = argv[++index];
    else throw new Error('usage: setup-form.mjs [--timeout <seconds>] [--no-open] [--form-only] [--programs ' + ENABLED_PROGRAMS.join(',') + '] [--current-yaml-file <path>]');
  }
  if (!Number.isFinite(options.timeout) || options.timeout <= 0) throw new Error('--timeout must be a positive number of seconds');
  const unknown = options.programs.filter((p) => !KNOWN_PROGRAMS.includes(p));
  if (unknown.length) throw new Error('--programs: unknown ' + unknown.join(', '));
  return options;
}

async function readExistingConfig(file) {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('orca-pod.yaml must be a regular file, not a directory or a link');
    const text = await readFile(file, 'utf8');
    return { text, hash: createHash('sha256').update(text).digest('hex') };
  } catch (error) {
    if (error.code === 'ENOENT') return { text: '', hash: null };
    throw error;
  }
}

function openBrowser(url) {
  const [command, args] = process.platform === 'darwin'
    ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  const result = spawnSync(command, args, { stdio: 'ignore', timeout: 10000 });
  return result.status === 0;
}

const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => controller.abort());

let targetPath = '';
let git;
let sourceHash = null;
let migration = null;
let profileUpgrade;
const setupSkillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pipelineSkill = findPipelineSkill(setupSkillDir);
try {
  if (!pipelineSkill) {
    const error = new Error(PIPELINE_MISSING(expectedPipelineSkill(setupSkillDir)));
    error.exitCode = 2;
    throw error;
  }
  await loadSiblingModules(pipelineSkill);
  const options = parseArgs(process.argv.slice(2));
  // Git is optional: outside a repository the config goes into the current folder (or its nearest parent with .orca-pod/).
  const location = configLocation(projectLocation(process.cwd()));
  git = location.git;
  if (!location.git) console.error('PROJECT ' + location.worktreeRoot + ' (not a Git repository: the config goes into this folder)');
  const root = location.worktreeRoot;
  let current;
  if (options.formOnly) {
    targetPath = location.activePath;
    const { readFormOnlyConfig } = await import('./form-only-config.mjs');
    const existing = readFormOnlyConfig(location);
    current = { text: existing.text, hash: existing.sourceHash };
  } else {
    // Full setup migrates old layouts and upgrades profiles before reading them.
    migration = migrationText(migrateLegacyConfig(location));
    if (migration) for (const line of migration.split('\n')) console.error('MIGRATION ' + line);
    targetPath = location.activePath; // a migrated worktree file wins over the shared one
    current = await readExistingConfig(targetPath);
    if (current.hash !== null) {
      profileUpgrade = upgradeProfiles(targetPath);
      if (profileUpgrade.status === 'upgraded') {
        console.error('PROFILE UPGRADE ' + JSON.stringify(profileUpgrade));
        current = await readExistingConfig(targetPath);
      }
    }
  }
  sourceHash = current.hash;
  const currentYaml = options.currentYamlFile ? readFileSync(options.currentYamlFile, 'utf8') : current.text;

  const { models, sources, providers } = await discoverCatalogs({ cwd: root, programs: options.programs });
  for (const source of sources) console.error('CATALOG ' + source);

  const form = await startPipelineForm({ memoryRoot: options.formOnly ? undefined : root, models, sources, providers, currentYaml, targetPath, profileUpgrade, timeout: options.timeout, signal: controller.signal });
  console.error('FORM URL: ' + form.url);
  if (options.open && !openBrowser(form.url)) console.error('The browser did not open automatically — open the link manually.');
  const outcome = await form.result;
  form.close();
  // No process.exit: let the accepted Submit/Cancel response flush; the closed server ends the loop.
  console.log(JSON.stringify({ ...outcome, targetPath, git, sourceHash, migration, profileUpgrade, sources }));
} catch (error) {
  // The Codex sandbox does not let the form open its local port.
  const message = error.syscall === 'listen' && ['EPERM', 'EACCES'].includes(error.code)
    ? 'The form cannot open a local port (' + error.message + '); in a sandbox, run setup-form.mjs with elevated permissions'
    : error.message || String(error);
  console.log(JSON.stringify({ status: 'error', targetPath, git, sourceHash, migration, profileUpgrade, url: '', error: message }));
  process.exitCode = error.exitCode ?? 1;
}
