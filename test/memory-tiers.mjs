// Run from the repository root. Full validates the separately executed campaigns.
// This command never downloads datasets or starts a model on its own.
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const [level,kit,results]=process.argv.slice(2);
assert.ok(['Quick','Standard','Full'].includes(level)&&kit,'Usage: node test/memory-tiers.mjs Quick|Standard|Full KIT [RESULTS]');
const home=fs.mkdtempSync(join(tmpdir(),'pod-tiers-'));
const env={...process.env,HOME:home,USERPROFILE:home,ORCA_MODEL_HOME:join(home,'no-weights')};
for(const name of ['ORCA_SESSION_ID','ORCA_TASK_ID','ORCA_MEMORY_ROLE','ORCA_AGENT_ID','ORCA_REVIEW_ID','ORCA_CHANGES_ONLY','ORCA_TEST_MODELS','ORCA_LIFECYCLE_AGENT']) delete env[name];
const live=['ORCA_TEST_E5_HOME','ORCA_RECOVERY_E5','ORCA_TEST_GRAPHIFY'];
if(level==='Quick') for(const name of live) delete env[name];
const run=args=>{
  console.log(JSON.stringify({level,run:args}));
  const r=spawnSync(process.execPath,args,{env,stdio:'inherit'});
  if(r.error) throw r.error;
  if(r.status!==0) throw Error('Failed '+args[0]+': '+r.status);
};
try {
  run([resolve(kit,'verify-kit.mjs')]);
  run(['test/memory-lifecycle.mjs',resolve(kit)]);
  run(['--test','--test-concurrency=1',...(level==='Quick'?['--test-name-pattern=Q[01][0-9]|AGENTS|managed|legacy|install|migrat']:[]),
    'test/memory-service.test.mjs','test/memory-recovery.test.mjs','test/memory-retrieval.test.mjs',
    'skills/orca-pod/scripts/config-location.test.mjs','skills/orca-pod/scripts/memory-model.test.mjs',
    'skills/orca-pod-setup/scripts/form-client.test.mjs','skills/orca-pod-setup/scripts/pi-extension.test.mjs',
    'skills/orca-pod-setup/scripts/ensure-project-instructions.test.mjs',
    'skills/orca-pod-setup/scripts/memory-migrate.test.mjs','skills/orca-pod-setup/scripts/setup-memory.test.mjs']);
  if(level!=='Quick') {
    for(const name of live) assert.ok(env[name] && fs.existsSync(env[name]),'Live integration unavailable: '+name);
  }
  if(level==='Full'){
    assert.ok(results,'See test/bench-memory/README.md to produce the evidence directory');
    const read=p=>fs.readFileSync(resolve(results,p),'utf8');
    const json=p=>JSON.parse(read(p));
    const verify=json('bench/verified.json');
    assert.equal(verify.inputs,12);
    assert.equal(verify.paired.test.questions,120);
    assert.equal(verify.paired.closed.questions,300);
    assert.equal(verify.integrity,18);
    assert.equal(verify.paired.mixed.rounds,5);
    assert.equal(json('bench/public/annotations.json').groups,500);
    assert.equal(json('agents/mobile/summary.json').attempts,384);
    assert.equal(json('vibe/history-audit.json').selfOrFuture,0);
    for(const m of ['basic','local']){
      const rows=read('logs/scale-'+m+'.jsonl').trim().split('\n').map(s=>JSON.parse(s));
      assert.equal(rows.at(-1).versions,99000);
      assert.equal(rows.filter(x=>x.operation==='parallel').length,12);
      if(m==='basic') assert.ok(rows.every(x=>!x.diagnostics?.encoded));
    }
    const matrix=json('COVERAGE.json');
    const ids=jsonFromKit('scenarios').cases.map(x=>x.id);
    assert.deepEqual(matrix.cases.map(x=>x.id),ids);
    assert.equal(matrix.decisions.length,18);
    for(const c of matrix.cases){
      assert.ok(c.command && c.observed && c.evidence.length);
      for(const path of c.evidence) assert.ok(fs.statSync(resolve(results,path)).size>0,path);
    }
    // An open comparison can be reported, but a completed one must also
    // have results from the corresponding experiment, not just unit tests.
    const passed=id=>matrix.cases.find(c=>c.id===id)?.status==='PASS';
    if(passed('F05')) {
      const rows=json('native-cycle/summary.json');
      for(const budget of ['common','native']) {
        const modes=rows.filter(row=>row.series===budget);
        assert.equal(new Set(modes.map(row=>row.engine)).size,6);
        assert.ok(modes.every(row=>row.n>0 && row.correct>=0 && row.correct<=row.n));
      }
    }
    if(passed('F07')) {
      const extension=json('vibe-extended/solver.json');
      const checked=json('vibe-extended/verification.json');
      const history=json('vibe-extended/OrcaPod-Memory-Results/vibe/history-audit.json');
      assert.equal(history.selfOrFuture,0);
      assert.equal(history.tasks,82);
      assert.equal(extension.attempted,history.tasks*8);
      assert.equal(extension.judged,extension.attempted);
      assert.equal(checked.records,extension.judged);
      assert.equal(extension.controls,history.tasks);
      assert.equal(checked.complete,true);
      assert.equal(extension.repeatAttempts,120);
      assert.equal(extension.missing.length,0);
    }
    if(passed('F08')) {
      const app=json('native-mobile/summary.json');
      assert.equal(Object.keys(app.repeats).length,16);
      assert.equal(app.allAttempts.n,384);
    }
    if(passed('F09')) {
      const cost=json('ownership/summary.json');
      assert.equal(cost.attempts,3000);
      assert.equal(json('ownership/judge.json').rows,cost.attempts);
      for(const n of [1,10,100]){
        const rows=cost.benchmarks.filter(row=>row.n===n);
        assert.equal(new Set(rows.map(row=>row.arm)).size,10);
        for(const row of rows) {
          assert.equal(row.solved+row.failures,n*3);
          assert.equal(row.tokensPerSuccess,row.solved ? row.tokens/row.solved : null);
        }
      }
    }
    const remaining=matrix.cases.filter(c=>c.status!=='PASS').map(c=>c.id);
    console.log(JSON.stringify({level,validated:ids.length,remaining,acceptance:matrix.assessment.integrity}));
    if(remaining.length) process.exitCode=2;
  }
} finally {fs.rmSync(home,{recursive:true,force:true});}
function jsonFromKit(name){return JSON.parse(fs.readFileSync(resolve(kit,'acceptance',name+'.json')));}
