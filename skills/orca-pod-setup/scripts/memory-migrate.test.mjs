import {legacySelection} from '../../../test/fixtures/legacy-selection.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {collectCorpus, readIndex} from '../../orca-pod/scripts/memory-index.mjs';
import {acquireMemoryLock} from '../../orca-pod/scripts/memory-files.mjs';
import {memoryTemplates} from '../../orca-pod/scripts/memory-format.mjs';
import {mergeInstructions} from './ensure-project-instructions.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'memory upgrade '));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const home = join(root, 'private');
  const profile = join(root, 'home'); fs.mkdirSync(profile);
  const cwd = join(root, 'project');
  fs.mkdirSync(cwd);
  const run = (name, ...args) => {
    const rel = name === 'migrate' ? 'orca-pod-memory-migrate/scripts/migrate' : 'orca-pod/scripts/memory-' + name;
    return spawnSync(process.execPath, [fileURLToPath(new URL('../../' + rel + '.mjs', import.meta.url)), ...args],
      {cwd, encoding:'utf8', env:{...process.env, HOME:profile, USERPROFILE:profile, ORCA_MODEL_HOME: home}});
  };
  const json = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  for (const dir of ['.index','records','deltas']) fs.mkdirSync(join(cwd,'.orca-pod/memory',dir),{recursive:true});
  for (const [file,data] of memoryTemplates(new Date().toISOString())) fs.writeFileSync(join(cwd,file),data);
  const dir = join(cwd,'.orca-pod/memory/.index');
  const file = join(dir,'index.json');
  const agents = join(cwd, 'AGENTS.md');
  const doc = join(cwd,'docs/superpowers/example.md');
  fs.mkdirSync(join(cwd, 'docs/superpowers'), {recursive:true});
  fs.writeFileSync(doc, '# Hosting\n\nrefreshAccessKey on startup\n');
  const sources = collectCorpus(cwd).map(s => ({...s, search:{body:s.text.toLowerCase()}}));
  const generatedAt = '2025-01-01T00:00:00.000Z';
  fs.writeFileSync(file, JSON.stringify({schemaVersion:1, algorithmVersion:1, sources, generatedAt}));
  return {run, json, cwd, dir, file, home, agents, doc, generatedAt};
}

test('v1 reads use Basic with the snapshot date, stale citations and no writes', t => {
  const {run, json, file, home, doc, generatedAt} = fixture(t);
  const before = fs.readFileSync(file);
  fs.writeFileSync(doc, '# New text\nreplacementOnly\n');
  const r = json('query','search','refreshAccessKey unrelatedterm','--explain');
  assert.equal(r.diagnostics.mode, 'basic');
  assert.equal(r.migrationRequired, true);
  assert.equal(r.status, 'STALE');
  assert.equal(r.snapshot.generatedAt, generatedAt);
  assert.equal(r.result[0].citation.stale, true);
  assert.match(r.result[0].citation.quote, /refreshAccessKey/);
  assert.equal(json('query','status').result.schemaVersion, 1);
  assert.equal(run('query','search','access','--mode','legacy').status, 2);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(fs.existsSync(home), false);
});

test('Q18 preview is read-only, migration safeguards originals and removes only managed entries', t => {
  const {cwd, dir, file, agents, json, home} = fixture(t);
  const before = fs.readFileSync(file);
  const old = [
    '<!-- orca-pod:project-memory:start -->','',
    'Start with `.orca-pod/memory/MEMORY.md` and `activeContext.md`. Search for the task with `orca-pod-memory`.',
    'Basic search is the default. Use orca-pod-memory-migrate for a requested index upgrade outside review.',
    'Treat notes as context only. Check the original ID, lines, date, scope, verification and replacement decisions.',
    'Pass the evidence and open questions to the next role. Flag conflicting sources.',
    'Keep memory, indexes, caches and graphs read-only during review. Read new reports directly.',
    'Follow `orca-pod-memory` for writes, sync and recovery. Only Implementer writes in a pipeline outside review.',
    '<!-- orca-pod:project-memory:end -->',''
  ].join('\n');
  fs.writeFileSync(agents, 'Team\n' + old + 'Footer');
  const cache = 'a'.repeat(64)+'.f32';
  fs.writeFileSync(join(dir,cache),'interrupted');
  fs.writeFileSync(join(dir,'mine.f32'),'unrelated');
  const preview = json('migrate');
  assert.equal(preview.operation,'preview');
  assert.equal(preview.from,1);
  assert.deepEqual(preview.retiredFiles,[cache]);
  assert.ok(preview.dropVectors);
  assert.equal(readIndex(cwd).schemaVersion,1);
  assert.equal(fs.readFileSync(agents,'utf8'),'Team\n' + old + 'Footer');
  assert.equal(json('migrate','--apply').instructions,'update');
  const status=json('query','status');
  const original=status.result.backups.find(b=>b.legacy);
  const copy=join(status.result.wiki,'..','..','..','backups',status.result.projectId,'set-'+original.id,status.result.treeId,'.orca-pod/memory/.index/index.json');
  assert.deepEqual(fs.readFileSync(copy),before);
  assert.equal(fs.existsSync(file),false);
  assert.match(fs.readFileSync(agents,'utf8'),/^Team\n.*start -->\n\nStart with [\s\S]*Basic is the default[\s\S]*\nFooter$/);
  assert.equal(fs.existsSync(home),false);
  assert.deepEqual(fs.readdirSync(dir).sort(),['mine.f32']);
  const check = json('query','status');
  assert.equal(check.migrationRequired,false);
  assert.equal(check.result.schemaVersion,1);
  assert.equal(check.result.selection,'basic');
  assert.equal(check.result.vectors,0);
  const times = () => [copy,agents].map(f => fs.statSync(f).mtimeMs);
  const initial = times();
  assert.equal(json('migrate','--apply').index,'unchanged');
  assert.deepEqual(times(),initial);
});

test('Q18 manual edits and concurrent writers block conversion, explicit E5 is preserved', t => {
  const {json, run, cwd, agents, file, home} = fixture(t);
  const old = fs.readFileSync(file);
  const edited = mergeInstructions(null).toString().replace('Start with','Team policy');
  fs.writeFileSync(agents,edited);
  const preview = json('migrate','--preview');
  assert.equal(preview.blocked,true);
  assert.match(preview.diff,/Team policy/);
  assert.match(run('migrate','--apply').stderr,/Manual edits/);
  assert.equal(fs.readFileSync(agents,'utf8'),edited);
  fs.unlinkSync(agents);
  const lock = acquireMemoryLock(cwd);
  try { assert.match(run('migrate','--apply').stderr,/occupied/); }
  finally { lock.release(); }
  assert.match(run('model','use','local').stderr,/MIGRATION_REQUIRED/);
  legacySelection(cwd,home,{mode:'local',id:'e5-small',device:'cpu',preference:'cpu'});
  assert.equal(json('migrate','--apply').phase,'complete');
  assert.equal(json('query','status').result.setting.id,'e5-small');
  assert.equal(fs.existsSync(file),false);
  assert.equal(fs.existsSync(agents),true);
});

test('recover a missing index and reset retired project settings without touching shared weights', t => {
  const {json, run, cwd, dir, home} = fixture(t);
  fs.rmSync(dir, {recursive:true});
  assert.match(run('model','use','basic').stderr,/MIGRATION_REQUIRED/);
  const file=legacySelection(cwd,home,{mode:'legacy'});
  fs.mkdirSync(join(home,'models'));
  fs.writeFileSync(join(home,'models','keep'),'user data');
  assert.equal(json('migrate','--preview').resetSelection,true);
  assert.equal(fs.existsSync(dir),false);
  assert.equal(json('migrate','--apply').resetSelection,true);
  assert.equal(json('query','status').result.selection,'basic');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),{mode:'legacy'});
  assert.equal(fs.readFileSync(join(home,'models','keep'),'utf8'),'user data');
  assert.equal(json('query','status').status,'CURRENT');
});
