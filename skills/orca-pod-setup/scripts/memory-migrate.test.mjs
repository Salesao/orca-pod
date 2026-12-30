import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {collectCorpus, readIndex} from '../../orca-pod/scripts/memory-index.mjs';
import {acquireMemoryLock} from '../../orca-pod/scripts/memory-files.mjs';
import {mergeInstructions} from './ensure-project-instructions.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'memory upgrade '));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const home = join(root, 'private');
  const cwd = join(root, 'project');
  fs.mkdirSync(cwd);
  const run = (name, ...args) => {
    const rel = name === 'migrate' ? 'orca-pod-memory-migrate/scripts/migrate' : 'orca-pod/scripts/memory-' + name;
    return spawnSync(process.execPath, [fileURLToPath(new URL('../../' + rel + '.mjs', import.meta.url)), ...args],
      {cwd, encoding:'utf8', env:{...process.env, ORCA_MODEL_HOME: home}});
  };
  const json = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(run('init').status, 0);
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

test('preview is read-only and migration preserves original sources and formatted instructions', t => {
  const {cwd, dir, file, agents, json, home} = fixture(t);
  const before = collectCorpus(cwd);
  const old = mergeInstructions(null).toString().replace(/^Basic search.*\n/m,'').replace('\n','\n\n');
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
  assert.deepEqual(collectCorpus(cwd),before);
  assert.match(fs.readFileSync(agents,'utf8'),/^Team\n.*start -->\n\nStart with [\s\S]*Basic search[\s\S]*\nFooter$/);
  assert.equal(fs.existsSync(home),false);
  assert.deepEqual(fs.readdirSync(dir).sort(),['index.json','mine.f32']);
  const check = json('query','status');
  assert.equal(check.migrationRequired,false);
  assert.equal(check.result.schemaVersion,2);
  assert.equal(check.result.selection,'basic');
  assert.equal(check.result.vectors,0);
  const times = () => [file,agents].map(f => fs.statSync(f).mtimeMs);
  const initial = times();
  assert.equal(json('migrate','--apply').index,'unchanged');
  assert.deepEqual(times(),initial);
});

test('manual edits, concurrent writers and explicit E5 block conversion before publication', t => {
  const {json, run, cwd, agents, file} = fixture(t);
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
  json('model','use','local');
  assert.match(run('migrate','--apply').stderr,/Local AI/);
  assert.equal(json('model','status').selected.id,'e5-small');
  assert.deepEqual(fs.readFileSync(file),old);
  assert.equal(fs.existsSync(agents),false);
});

test('recover a missing index and reset retired project settings without touching shared weights', t => {
  const {json, dir, home} = fixture(t);
  fs.rmSync(dir, {recursive:true});
  json('model','use','basic');
  const settings = join(home,'projects');
  const file = join(settings,fs.readdirSync(settings)[0]);
  fs.writeFileSync(file,JSON.stringify({mode:'legacy'}));
  fs.mkdirSync(join(home,'models'));
  fs.writeFileSync(join(home,'models','keep'),'user data');
  assert.equal(json('migrate','--preview').resetSelection,true);
  assert.equal(fs.existsSync(dir),false);
  assert.equal(json('migrate','--apply').resetSelection,true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),{mode:'basic'});
  assert.equal(fs.readFileSync(join(home,'models','keep'),'utf8'),'user data');
  assert.equal(json('query','status').status,'CURRENT');
});
