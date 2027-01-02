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

test('managed roles and helpers contribute scoped evidence without mutating review inputs', () => {
  const skill = read('orca-pod/SKILL.md');
  assert.match(skill, /Every role except Planner can contribute/);
  assert.match(skill, /Only Planner may ask a targeted question/);
  assert.match(skill, /FINAL_APPROVED/);
  assert.match(skill, /SELF_VERIFIED/);
  assert.match(skill, /memory-query\.mjs context/);
  assert.doesNotMatch(skill, /only Implementer writes|activeContext\.md/i);
  const prompts = read('orca-pod/references/handoff-contracts.md');
  assert.equal(prompts.match(/^MEMORY EVIDENCE: .*knowledge and version IDs.*primary IDs and lines.*verification.*open questions/gm)?.length, 4);
  assert.equal(prompts.match(/^MEMORY: .*generation.*task.*budget.*review ID/gm)?.length, 4);
  assert.match(read('orca-pod/references/standalone-review.md'),/ORCA_CHANGES_ONLY=1/);
  assert.match(read('orca-pod/references/review-protocol.md'),/ORCA_REVIEW_ID/);
  assert.match(read('orca-pod/references/planner-work.md'),/confirm --interactive/);
  for (const role of ['planner','implementer','reviewer','chief-reviewer']) {
    const prompt=read('pod-' + role + '/SKILL.md');
    assert.match(prompt, /verify sources and replacements/);
    if(role==='planner') assert.match(prompt,/Never publish ordinary cards/);
    else assert.match(prompt,/Memory Service/);
    if(role.includes('reviewer')) assert.match(prompt,/outside that snapshot/);
  }
  for (const host of ['claude', 'codex', 'omp', 'pi']) {
    const dir = join('orca-pod', 'agents', host);
    for (const file of readdirSync(join(skills, dir))) {
      const definition=read(join(dir,file)).replace(/\s+/g,' ');
      assert.match(definition, /frozen review input/, file);
      assert.match(definition, /Contribute scoped observations through Memory Service as yourself/, file);
      assert.match(definition, /Never edit storage/,file);
    }
  }
  const setup=read('orca-pod-setup/SKILL.md');
  assert.match(setup, /multilingual E5-small ONNX Q8/);
  assert.match(setup,/--profiles <memory\.profileToken>/);
  assert.match(setup,/orca-pod-memory-maintenance/);
});

test('both memory guides cover shared model assets, manual migration and verified recovery', () => {
  const models = JSON.parse(read('orca-pod/scripts/memory-models.json'));
  for (const text of [guide,read('orca-pod-memory/README.ru.md')]) {
    const blocks = [...text.matchAll(/^```(?:bash|sh)\n([\s\S]*?)^```/gm)].map(m=>m[1]).join('\n');
    for (const model of models) {
      const row = text.split('\n').find(line=>line.startsWith('| `' + model.id + '` |'));
      assert.ok(row, model.id);
      const size = model.bytes + model.files.reduce((sum,f)=>sum+f.bytes,0);
      assert.ok(row.replace(',','.').includes((size / 1e6).toFixed(2)), model.id);
      assert.ok(row.includes('| ' + model.dimensions + ' |'), model.id);
    }
    assert.deepEqual(models.map(m=>m.id), ['e5-small']);
    assert.doesNotMatch(blocks, /use legacy|rubert-tiny|qwen3|--engine/);
    for (const cmd of ['install','import','use local','use basic']) {
      assert.ok(blocks.includes(cmd), cmd);
    }
    for (const token of ['Node.js 24','memory.sqlite','orca-pod-memory-migrate','orca-pod-memory-maintenance','restore']) {
      assert.ok(text.includes(token),token);
    }
  }
});

test('Basic commands work in an isolated installation, with no legacy directory or model', t => {
  const root = mkdtempSync(join(tmpdir(), 'orca docs '));
  t.after(() => rmSync(root, {force:true, recursive:true}));
  const cwd = join(root, 'Проект камера'); // ru-fixture
  const installed = join(root,'installed skills');
  const home = join(root,'private profile');
  mkdirSync(cwd);
  mkdirSync(home);
  for (const name of ['orca-pod','orca-pod-memory','orca-pod-setup','orca-pod-memory-migrate','orca-pod-memory-maintenance']) {
    cpSync(join(skills,name),join(installed,name),{recursive:true});
  }
  const run = (script,args=[],input) => {
    const owner = script.startsWith('ensure') ? 'orca-pod-setup' : 'orca-pod';
    const result = spawnSync(process.execPath,[join(installed,owner,'scripts',script+'.mjs'),...args],
      {cwd, input:input && JSON.stringify(input), encoding:'utf8', env:{...process.env,
        HOME:home,USERPROFILE:home,ORCA_MODEL_HOME:join(home,'private models'),
        ORCA_MEMORY_ROLE:'standalone',ORCA_SESSION_ID:'docs',ORCA_TASK_ID:'instructions'}});
    assert.equal(result.status, 0, script + ': ' + result.stderr);
    return result.stdout;
  };
  run('memory-init');
  try {
    const path = 'docs/superpowers/specs/camera.md';
    mkdirSync(join(cwd,'docs/superpowers/specs'),{recursive:true});
    const text='Use routeCloudOverCellular for the camera.';
    writeFileSync(join(cwd,path),text+'\n');
    const card=JSON.parse(run('memory',['publish','-'],{operationId:'camera',subject:'Camera routing',text,
      scope:{project:true},evidence:[{source:'camera',path,method:'observed',fragment:text}]}));
    run('memory-lint');
    run('memory-sync',['--index-only']);
    run('ensure-project-instructions');
    const query=(...args)=>{
      const raw=JSON.parse(run('memory-query',args));
      assert.equal(raw.status,'CURRENT');
      return raw;
    };
    const {result}=query('status');
    assert.equal(result.selection,'basic');
    assert.equal(result.schemaVersion,1);
    assert.equal(result.vectors,0);
    assert.ok(existsSync(result.wiki));
    const exact=query('search','routeCloudOverCellular','--limit','5','--explain');
    assert.equal(exact.diagnostics.mode,'basic');
    assert.equal(exact.result[0].id,card.id);
    assert.equal(exact.result[0].ranks.lexical,1);
    const shown=query('show',card.id).result[0];
    assert.equal(shown.text,text);
    assert.equal(shown.evidence[0].path,path);
    assert.equal(shown.evidence[0].fragment,text);
    query('search','camera','--history');
    query('search','camera','--mode','basic');
    query('links',card.id);
    for (const name of ['topics','recent','context']) query(name);
    assert.equal(existsSync(join(cwd,'.orca-pod/memory')),false);
    assert.equal(existsSync(join(home,'private models')),false);
  } finally { run('memory',['close']); }
});
