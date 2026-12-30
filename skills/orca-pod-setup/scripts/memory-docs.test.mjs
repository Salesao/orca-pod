import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const skills = fileURLToPath(new URL('../../', import.meta.url));
const read = file => readFileSync(join(skills, file), 'utf8');
const guide = read('orca-pod-memory/README.md');

test('managed roles, standalone roles and child prompts pass evidence without transferring write access', () => {
  const skill = read('orca-pod-memory/SKILL.md');
  assert.match(skill, /only Implementer writes memory, outside review/);
  assert.match(skill, /Coordinator, Planner, Reviewer, Chief Reviewer and all children read only/);
  assert.match(skill, /indexes, caches, model settings and graphs read-only during review/);
  assert.match(skill, /FINAL_APPROVED/);
  assert.match(skill, /SELF_VERIFIED/);
  assert.match(read('orca-pod/SKILL.md'), /Coordinator, Planner, Reviewer and Chief Reviewer read/);
  const prompts = read('orca-pod/references/handoff-contracts.md');
  assert.equal(prompts.match(/^MEMORY EVIDENCE: .*primary IDs and lines.*verification.*open questions/gm)?.length, 4);
  for (const role of ['planner','implementer','reviewer','chief-reviewer']) {
    assert.match(read('pod-' + role + '/SKILL.md'), /verify sources and replacements.*read-only/);
  }
  for (const host of ['claude', 'codex', 'omp', 'pi']) {
    const dir = join('orca-pod', 'agents', host);
    for (const file of readdirSync(join(skills, dir))) {
      assert.match(read(join(dir,file)), /Keep project memory, indexes, caches and graphs read-only/, file);
    }
  }
  assert.match(read('orca-pod-setup/SKILL.md'), /multilingual E5-small ONNX Q8/);
});

test('both memory guides describe the shipped catalog and the same install, switch and rollback commands', () => {
  const models = JSON.parse(read('orca-pod/scripts/memory-models.json'));
  for (const text of [guide,read('orca-pod-memory/README.ru.md')]) {
    const blocks = [...text.matchAll(/^```bash\n([\s\S]*?)^```/gm)].map(m=>m[1]).join('\n');
    for (const field of ['profileSpace','selectedSpace','space','compatible']) {
      assert.ok(text.includes('`' + field + '`'), field);
    }
    for (const model of models) {
      const row = text.split('\n').find(line=>line.startsWith('| `' + model.id + '` |'));
      assert.ok(row, model.id);
      const size = model.bytes + model.files.reduce((sum,f)=>sum+f.bytes,0);
      assert.ok(row.replace(',','.').includes((size / 1e6).toFixed(2)), model.id);
      assert.ok(row.includes('| ' + model.dimensions + ' |'), model.id);
    }
    assert.deepEqual(models.map(m=>m.id), ['e5-small']);
    assert.doesNotMatch(blocks, /use legacy|rubert-tiny|qwen3|--engine/);
    for (const cmd of ['memory-model.mjs" install', 'use local', 'use basic', 'import "$E5_DIR"',
      '--index-only --drop-vectors', 'migrate.mjs" --preview', 'migrate.mjs" --apply',
      '$OLD_POD/scripts/memory-sync.mjs" --index-only']) {
      assert.ok(blocks.includes(cmd), cmd);
    }
  }
});

test('the Basic quick start and all documented read commands work in an isolated installation', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orca docs '));
  t.after(() => rmSync(root, {force:true, recursive:true}));
  const cwd = join(root, 'Проект камера'); // ru-fixture
  const installed = join(root,'installed skills');
  mkdirSync(cwd);
  for (const name of ['orca-pod','orca-pod-memory','orca-pod-setup']) {
    cpSync(join(skills,name),join(installed,name),{recursive:true});
  }
  const home = join(root,'private models');
  const run = (script,...args) => {
    const owner = script.startsWith('ensure') ? 'orca-pod-setup' : 'orca-pod';
    const result = spawnSync(process.execPath,[join(installed,owner,'scripts',script+'.mjs'),...args],
      {cwd, encoding:'utf8', env:{...process.env, ORCA_MODEL_HOME:home}});
    assert.equal(result.status, 0, script + ': ' + result.stderr);
    return result.stdout;
  };
  run('memory-init');
  const path = 'docs/superpowers/specs/camera.md';
  mkdirSync(join(cwd,'docs/superpowers/specs'),{recursive:true});
  const sample = JSON.parse(guide.match(/^```json\n([\s\S]*?)^```/m)[1]);
  assert.equal(sample.id, 'file:' + path);
  const [heading,,body] = sample.citation.quote.split('\n');
  assert.ok(guide.includes("'" + heading + "' '' '" + body + "' > " + path));
  writeFileSync(join(cwd,path),sample.citation.quote + '\n');
  run('memory-lint');
  run('memory-sync','--index-only');
  run('ensure-project-instructions');
  const readCommands = [...guide.matchAll(/^node "\$POD\/scripts\/memory-query.mjs" (.*)$/gm)];
  assert.ok(readCommands.length>=9);
  const seen = new Set();
  for (const [,command] of readCommands) {
    // Parse only read-only CLI arguments. Never execute shell text from Markdown.
    const args = [...command.matchAll(/"([^"]+)"|(\S+)/g)].map(m=>m[1]??m[2]).map(a=>a==='$SOURCE_ID'?sample.id:a);
    const raw = JSON.parse(run('memory-query',...args));
    assert.equal(raw.status,'CURRENT');
    const result = raw.result;
    seen.add(args[0]);
    if (args[0]==='search' && args[1]==='routeCloudOverCellular') {
      assert.equal(raw.diagnostics.mode,'basic');
      assert.equal(result[0].id,sample.id);
      assert.equal(result[0].ranks.lexical,1);
      for (const [k,v] of Object.entries(sample.citation)) assert.deepEqual(result[0].citation[k],v);
    }
    if (args[0]==='show') assert.equal(result.text.trimEnd(),sample.citation.quote);
    if (args[0]==='status') {
      assert.equal(result.schemaVersion,2);
      assert.equal(result.vectors,0);
    }
  }
  assert.deepEqual([...seen].sort(),['context','links','recent','search','show','status','topics']);
  assert.equal(existsSync(join(home,'models')),false);
  assert.equal(existsSync(join(home,'runtime')),false);
});
