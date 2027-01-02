import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelProfile, openModel, verifyModel } from './memory-model.mjs';
import { normalize } from './memory-model-onnx.mjs';

const cli = fileURLToPath(new URL('./memory-model.mjs', import.meta.url));

function fixture(t) {
  const temp = fs.mkdtempSync(join(tmpdir(), 'orca-model-'));
  t.after(() => fs.rmSync(temp, {recursive: true, force: true}));
  const home = join(temp, 'local assets');
  const root = join(temp, 'Проект один'); // ru-fixture
  const other = join(temp, 'project two');
  fs.mkdirSync(root);
  fs.mkdirSync(other);
  function invoke(cwd, args, expected = 0) {
    const run = spawnSync(process.execPath, [cli, ...args], {
      env: {...process.env, ORCA_MODEL_HOME: home}, cwd, encoding: 'utf8'
    });
    assert.equal(run.status, expected, run.stderr || run.stdout);
    return expected ? run.stderr : JSON.parse(run.stdout);
  }
  return {root, other, home, invoke};
}

test('model list and status are offline reads with no initialization', t => {
  const {root, home, invoke} = fixture(t);
  const rows = invoke(root, ['list']);
  assert.deepEqual(rows.map(m => m.id), ['e5-small']);
  for (const row of rows) {
    assert.match(row.sha256, /^[0-9a-f]{64}$/);
    assert.match(row.revision, /^[0-9a-f]{40}$/);
    assert.equal(row.downloadBytes, row.bytes + row.files.reduce((a, x) => a + x.bytes, 0));
    assert.equal(row.installed, false);
  }
  assert.deepEqual(invoke(root, ['status']).selected, {mode: 'basic'});
  assert.equal(fs.existsSync(home), false);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('selection follows the real project path and never fetches a missing model', t => {
  const {root, other, home, invoke} = fixture(t);
  invoke(root, ['use', 'local']);
  const missing = invoke(root, ['status']);
  assert.equal(missing.selected.id, 'e5-small');
  assert.equal(missing.assets, 'unavailable');
  assert.match(missing.reason, /Missing/);
  assert.equal(invoke(other, ['status']).selected.mode, 'basic');
  invoke(root, ['use', 'e5-small']);
  assert.equal(invoke(root, ['status']).selected.id, 'e5-small');
  invoke(root, ['use', 'basic']);
  assert.equal(invoke(root, ['status']).selected.mode, 'basic');
  for (const arg of ['legacy', 'rubert-tiny', 'qwen3-0.6b', 'bge-m3']) {
    assert.match(invoke(root, ['use', arg], 1), /use basic/);
  }
  assert.match(invoke(root, ['use', 'local', '--gpu'], 1), /use basic/);
  assert.deepEqual(fs.readdirSync(home), ['projects']);
  assert.deepEqual(fs.readdirSync(root), []);
  const dir = join(home, 'projects');
  const file = join(dir, fs.readdirSync(dir)[0]);
  for (const retired of [{mode:'legacy'}, {mode:'local',id:'rubert-tiny'}]) {
    fs.writeFileSync(file, JSON.stringify(retired));
    const {selected} = invoke(root, ['status']);
    assert.equal(selected.mode, 'basic');
    assert.match(selected.reason, /Retired/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), retired);
  }
});

test('corrupt local imports fail before graph conversion and leave no partial model', async t => {
  const {root, home, invoke} = fixture(t);
  const profile = modelProfile('e5-small');
  const weights = join(root, profile.file);
  fs.mkdirSync(join(root, 'onnx'));
  fs.writeFileSync(weights, 'missing pieces');
  assert.match(invoke(root, ['import', root], 1), /size/);
  fs.truncateSync(weights, profile.bytes);
  assert.match(invoke(root, ['import', root], 1), /SHA-256/);
  assert.deepEqual(fs.readdirSync(join(home, 'models')), []);
  await assert.rejects(verifyModel(profile, root), /SHA-256/);
  await assert.rejects(openModel({...profile, directory: root}), /SHA-256/);
  assert.equal(fs.statSync(weights).size, profile.bytes);
});

test('remove only touches catalog assets, even when other files coexist', t => {
  const {root, home, invoke} = fixture(t);
  const profile = modelProfile();
  const dir = join(home, 'models', profile.key);
  fs.mkdirSync(join(dir, 'onnx'), {recursive: true});
  fs.writeFileSync(join(dir, profile.file), 'corrupt');
  fs.writeFileSync(join(dir, 'unrelated.md'), 'keep');
  invoke(root, ['remove']);
  assert.deepEqual(fs.readdirSync(dir), ['unrelated.md']);
  assert.equal(fs.readFileSync(join(dir, 'unrelated.md'), 'utf8'), 'keep');
});

test('the CPU profile preserves existing E5 vectors and rejects retired spaces', () => {
  const profile = modelProfile();
  assert.equal(profile.space, '42ab9e1667edaae797a895d1fd0318e06a2657bb6c2ffc1ab2c3f1e7a41bfcf3');
  assert.equal(profile.query, 'query: ');
  assert.equal(profile.document, 'passage: ');
  assert.throws(() => modelProfile('rubert-tiny'), /Unsupported/);
  assert.throws(() => modelProfile('e5-small', 'gpu'), /Unsupported/);
});

test('1.4.0 CPU settings remain read-only until a writer resolves Automatic', t => {
  const {root,home,invoke} = fixture(t);
  invoke(root,['use','local','cpu']);
  const file = join(home,'projects',fs.readdirSync(join(home,'projects'))[0]);
  const old = JSON.stringify({mode:'local',id:'e5-small',device:'cpu'});
  fs.writeFileSync(file,old);
  const {selected} = invoke(root,['status']);
  assert.equal(selected.device,'cpu');
  assert.equal(selected.preference,'auto');
  assert.equal(selected.pending,true);
  assert.equal(fs.readFileSync(file,'utf8'),old);
  assert.deepEqual(fs.readdirSync(home),['projects']);
});

test('malformed provider output is rejected before caching', () => {
  for (const values of [[0, 0], [1, NaN], [1, null], [Infinity, 2], [1]]) {
    assert.throws(() => normalize(values, 2));
  }
  assert.deepEqual(normalize([3, 4], 2), new Float32Array([0.6, 0.8]));
});

// Optional real offline checks. The default test suite never downloads weights.
if (process.env.ORCA_TEST_MODELS === '1') {
  test('real E5 can reopen offline after releasing its worker', async () => {
    for (let run = 0; run < 2; run++) {
      const profile = modelProfile();
      const session = await openModel(profile);
      try {
        const first = await session.encode('How do I restore an account?', 'query');
        const next = await session.encode('How do I restore an account?', 'query');
        assert.equal(first.length, profile.dimensions);
        assert.ok(Math.abs(Math.hypot(...first) - 1) < 1e-5);
        assert.deepEqual(first, next);
        await assert.rejects(session.encode('word '.repeat(900)), /limit/);
      } finally { await session.close(); }
      await assert.rejects(session.encode('closed'), /closed/);
    }
  });
}

test('legacy use refuses to change selection before migration',t=>{
  const {root,home,invoke}=fixture(t);
  fs.mkdirSync(join(root,'.orca-pod','memory'),{recursive:true});
  assert.match(invoke(root,['use','local','cpu'],1),/MIGRATION_REQUIRED/);
  assert.match(invoke(root,['use','basic'],1),/MIGRATION_REQUIRED/);
  assert.equal(fs.existsSync(home),false);
});

test('new project honors an explicit selection on init without leaking it to a replacement',t=>{
  const {root,home}=fixture(t);
  const env={...process.env,HOME:home,USERPROFILE:home,ORCA_MODEL_HOME:join(home,'weights')};
  fs.mkdirSync(home);
  const run=(script,...args)=>{
    const p=spawnSync(process.execPath,[join(import.meta.dirname,script),...args],{cwd:root,env,encoding:'utf8'});
    assert.equal(p.status,0,p.stderr);
    return JSON.parse(p.stdout);
  };
  assert.match(run('memory-model.mjs','use','local','cpu').next,/memory-init/);
  try{
    assert.equal(run('memory-init.mjs').result.setting.mode,'local');
  }finally{run('memory.mjs','close');}
  fs.renameSync(root,root+' previous');
  fs.mkdirSync(root);
  assert.equal(run('memory-model.mjs','status').selected.mode,'basic');
  try{
    assert.equal(run('memory-init.mjs').result.setting.mode,'basic');
  }finally{run('memory.mjs','close');}
});

test('pre-init worktree selection survives setup in a sibling without overriding a later choice', t=>{
  const {root,home,other}=fixture(t);
  const env={...process.env,HOME:home,USERPROFILE:home,ORCA_MODEL_HOME:join(home,'weights')};
  fs.mkdirSync(home);
  const run=(cwd,command,...args)=>{
    const git=command==='git';
    const p=spawnSync(git?'git':process.execPath,git?args:[join(import.meta.dirname,command),...args],{cwd,env,encoding:'utf8'});
    assert.equal(p.status,0,p.stderr);
    if(!git)return JSON.parse(p.stdout);
  };
  run(root,'git','init','-q');
  run(root,'git','-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','setup');
  run(root,'git','worktree','add','--detach',other);
  run(other,'memory-model.mjs','use','basic');
  run(root,'memory-model.mjs','use','local','cpu');
  try{
    assert.equal(run(root,'memory-init.mjs').result.setting.mode,'local');
    const status=run(other,'memory-init.mjs').result;
    assert.equal(status.setting.mode,'basic');
    assert.equal(status.projectDefault.setting.mode,'local');
    run(other,'memory-model.mjs','use','local','cpu');
    assert.equal(run(other,'memory-init.mjs').result.setting.mode,'local');
  }finally{run(root,'memory.mjs','close');}
});
