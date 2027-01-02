import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openEngine } from '../skills/orca-pod/scripts/store/engine.mjs';
import { resolveProject, secureDir, snapshot } from '../skills/orca-pod/scripts/store/project.mjs';
import { paths, walk, read, witness } from '../skills/orca-pod/scripts/store/recovery-files.mjs';
import { bundlePath } from '../skills/orca-pod/scripts/store/recovery-snapshots.mjs';
import { previewMigration } from '../skills/orca-pod/scripts/store/migrate-inventory.mjs';
import { memoryTemplates } from '../skills/orca-pod/scripts/memory-format.mjs';
import { saveSelection } from '../skills/orca-pod/scripts/memory-model.mjs';

const cli=fileURLToPath(new URL('../skills/orca-pod-memory-migrate/scripts/migrate.mjs',import.meta.url));
const approved={userApproved:true};
const scope={project:true};
const marker='SYNTHETIC-'+randomUUID();
const survivor='Neighbor setting remains useful.';
const publish=(subject,text,source='test')=>({subject,text,scope,evidence:[{source,method:'tested',fragment:text}]});
const fail=at=>({fault(phase){ if(phase===at) throw Error('Interrupted at '+at); }});
function legacy(root,text='',record) {
  for (const dir of ['.index','records','deltas']) fs.mkdirSync(join(root,'.orca-pod/memory',dir),{recursive:true});
  for (const [file,body] of memoryTemplates('2026-01-03T00:00:00.000Z')) fs.writeFileSync(join(root,file),body);
  fs.appendFileSync(join(root,'.orca-pod/memory/activeContext.md'),text);
  if (record) {
    const data={schemaVersion:1,taskId:'same',mode:'standalone',title:'Prior result',summary:'Imported result',
      outcome:'partial',verification:'self-checked',tags:[],items:[{kind:'fact',basis:'user-stated',text:record,
        sources:[{kind:'conversation',reference:'fixture-1',note:'Synthetic'}]}],
      supersedes:[],recordedAt:'2026-01-03T00:00:00.000Z'};
    fs.writeFileSync(join(root,'.orca-pod/memory/records/same.json'),JSON.stringify(data));
  }
}
async function measured(t,id,action,run) {
  const started=performance.now(), cpu=process.cpuUsage();
  const result=await run();
  const {user,system}=process.cpuUsage(cpu);
  const fields={id,action,ms:performance.now()-started,cpuMs:(user+system)/1000,
    peakRSSKiB:process.resourceUsage().maxRSS,bytes:result.bytes??null,
    event:result.event??null,recoveredLoss:result.lost??null,cleaned:result.cleaned??null,
    note:'Single process, high water since startup; no worker accounting'};
  t.diagnostic('recovery-metric '+JSON.stringify(fields));
  return result;
}
function fixture(t,setup) {
  const dir=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'pod recovery ')));
  const profile=join(dir,'private');
  fs.mkdirSync(profile); const original={...process.env};
  Object.assign(process.env,{HOME:profile,USERPROFILE:profile,ORCA_MODEL_HOME:join(dir,'model')});
  assert.equal(homedir(),profile);
  const root=join(dir,'project space'); fs.mkdirSync(root);
  let project,engine;
  t.after(async()=>{
    await engine?.close();
    for (const key of ['HOME','USERPROFILE','ORCA_MODEL_HOME']) {
      if (original[key]===undefined) delete process.env[key]; else process.env[key]=original[key];
    }
    fs.rmSync(dir,{recursive:true,force:true});
  });
  setup?.(root,dir);
  function open(first=false) {
    project=resolveProject(root,{create:first,migrate:first});
    secureDir(project.dir);
    engine=openEngine(project);
  }
  open(true);
  return {root,project,profile,...paths(project),
    async close(){ await engine.close(); engine=undefined; },
    open,call(command,q={},host={}) {
      return engine.dispatch({...project,...snapshot(project),role:'standalone',session:'session',task:'task',agent:'agent',...host},
        {command,operationId:randomUUID(),...q});
    }};
}
function noMarker(root){
  for(const name of walk(root)) assert.equal(read(join(root,name)).includes(Buffer.from(marker)),false,'Residual in '+name);
}

test('Q03 SQLite disabled refuses manual migration before changing sources',t=>{
  const dir=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'legacy no sqlite ')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const home=join(dir,'home'); fs.mkdirSync(home);
  legacy(dir,survivor);
  fs.writeFileSync(join(dir,'AGENTS.md'),'Team');
  const bytes=()=>walk(dir).map(name=>read(join(dir,name)));
  const before=bytes();
  for(const flag of ['--preview','--apply']) {
    const r=spawnSync(process.execPath,['--no-experimental-sqlite',cli,flag],{cwd:dir,encoding:'utf8',
      env:{...process.env,HOME:home,USERPROFILE:home,ORCA_MODEL_HOME:join(home,'model')}});
    assert.notEqual(r.status,0);
    assert.match(r.stderr,/SQLite unavailable/);
    assert.deepEqual(bytes(),before);
  }
  const fixture=join(dir,'no-fts.mjs');
  fs.writeFileSync(fixture,[
    "import { DatabaseSync } from 'node:sqlite';",
    "const exec=DatabaseSync.prototype.exec;",
    "DatabaseSync.prototype.exec=function(sql) { return exec.call(this,sql.replace('USING fts5','USING unavailable_fts5')); };"
  ].join('\n'));
  const protectedInput=bytes();
  const noFTS=spawnSync(process.execPath,['--import',fixture,cli,'--apply'],{cwd:dir,encoding:'utf8',
    env:{...process.env,HOME:home,USERPROFILE:home,ORCA_MODEL_HOME:join(home,'model')}});
  assert.notEqual(noFTS.status,0);
  assert.match(noFTS.stderr,/fts5/i);
  assert.deepEqual(bytes(),protectedInput);
});

test('S12 snapshot covers WAL, Planner evidence and pending Wiki; failed publication keeps prior point',async t=>{
  const f=fixture(t);
  const v=await f.call('publish',{...publish('Network',survivor),kind:'requirement'});
  const ask=await f.call('ask',{id:v.id,scope,question:'Confirm this setting?'},{role:'planner'});
  await f.call('confirm',{questionId:ask.id,scope,expectedVersion:v.id,replyRef:'reply-1'},{...approved,role:'planner'});
  const page=join(f.wiki,v.knowledge_id+'.md');
  fs.appendFileSync(page,'Local annotation\n');
  assert.ok(fs.statSync(f.db+'-wal').size>0);
  for (const type of ['Lightweight','Full']) {
    const b=await measured(t,'S12','backup-'+type,()=>f.call('backup',{type}));
    const {manifest}=await f.call('verify',{backupId:b.backupId});
    assert.equal(manifest.event,3);
    assert.ok(manifest.files.find(x=>x.name==='memory.sqlite'));
    assert.equal(manifest.deletionRevision,0);
    assert.match(fs.readFileSync(join(bundlePath(f.project,b.backupId),'wiki',v.knowledge_id+'.md'),'utf8'),/Local annotation/);
    await assert.rejects(f.call('backup',{type},fail('before-backup-publication')),/Interrupted/);
    assert.equal((await f.call('verify',{backupId:b.backupId})).verified,true);
    const restored=await measured(t,'S12','restore-'+type,()=>f.call('restore',{backupId:b.backupId,apply:true},approved));
    assert.equal(restored.lost,0);
    assert.ok((await f.call('show',{value:v.id})).result[0].flags.includes('USER_CONFIRMED'));
    assert.match(fs.readFileSync(page,'utf8'),/Local annotation/);
  }
  await assert.rejects(f.call('backup',{directory:'elsewhere'}),/FIXED_STORAGE/);
  const b=await f.call('backup',{type:'Full'});
  fs.appendFileSync(join(bundlePath(f.project,b.backupId),'memory.sqlite'),'damaged');
  await assert.rejects(f.call('verify',{backupId:b.backupId}),/CHECKSUM/);
});

for (const gap of [false,true]) test('S13 independent change journal after database corruption, gap='+gap,async t=>{
  const f=fixture(t);
  await f.call('init');
  const before=await f.call('backup',{type:'Full'});
  const last=await f.call('publish',publish('Network',survivor));
  await f.close();
  const ack=witness(f.project,'ack');
  if (gap) fs.rmSync(join(f.tail,ack.base+'-'+ack.event+'.changeset'));
  fs.writeFileSync(f.db,'damaged header');
  const start=performance.now();
  f.open();
  if (gap) {
    await assert.rejects(f.call('status'),/RECOVERY_GAP.*acknowledged 2/);
    assert.equal(fs.readFileSync(f.db,'utf8'),'damaged header');
  } else {
    const status=await f.call('status');
    assert.equal(status.result.generation,2);
    assert.equal(status.result.acknowledged,last.event);
    assert.equal(status.result.sources,1);
    assert.equal((await f.call('show',{value:last.id})).result[0].text,survivor);
    await assert.rejects(f.call('publish',{...publish('X','stale'),generation:1}),/STALE_GENERATION/);
    t.diagnostic(JSON.stringify({snapshot:before.event,ack:last.event,recovered:status.result.event,elapsedMs:performance.now()-start}));
  }
});

test('Q14 S14 block before purge, survive restart, sanitize every managed representation and prevent re-import',async t=>{
  const f=fixture(t,root=>legacy(root,survivor+'\n'+marker+'\n'));
  const migration=await f.call('migrate',{apply:true});
  const found=await f.call('search',{value:marker,candidates:true,detail:'verification'});
  const hit=found.result.find(v=>v.text===marker);
  assert.ok(hit);
  const review=await f.call('review',{}, {role:'reviewer'});
  const copies=[migration.before,migration.after];
  for(const type of ['Lightweight','Full']) copies.push((await f.call('backup',{type})).backupId);
  const input={knowledgeId:hit.knowledge_id,apply:true,operationId:'erase-1'};
  await assert.rejects(f.call('erase',input,{...approved,...fail('after-deletion-barrier')}),/Interrupted/);
  await assert.rejects(f.call('show',{value:hit.id}),/CLEANUP_INCOMPLETE/);
  await f.close(); f.open();
  assert.equal((await f.call('status')).result.cleanup,'CLEAN');
  assert.equal((await f.call('erase',input,approved)).cleaned,true);
  for(const command of ['show','search','recent','links','context','topics']) {
    const result=await f.call(command,{reviewId:review.reviewId,value:hit.id,history:true,explain:true},{role:'reviewer'});
    assert.ok(!JSON.stringify(result).includes(marker));
  }
  await assert.rejects(f.call('publish',{...publish('Another label',marker),evidence:[
    {source:hit.evidence[0].source,fragmentId:hit.evidence[0].fragment_id,method:'tested'}]}),/DELETED_FRAGMENT/);
  for(const backupId of copies) {
    const {manifest}=await f.call('verify',{backupId});
    assert.ok(manifest.redactedAt);
    if (manifest.legacy) {
      const verification=await f.call('restore',{backupId,apply:true},approved);
      assert.equal(verification.isolated,true);
      assert.ok(verification.trees[0].pages>=7);
      const file=manifest.files.find(x=>x.name.endsWith('activeContext.md'));
      assert.ok(read(join(bundlePath(f.project,backupId),file.name)).includes(survivor));
    } else {
      const r=await f.call('restore',{backupId,apply:true},approved);
      assert.equal(r.lost,0);
      assert.equal((await f.call('search',{value:'Neighbor',candidates:true})).result[0].text,survivor);
    }
    noMarker(f.profile);
  }
});

test('S15 damaged bundle blocks completion without discarding other knowledge',async t=>{
  const f=fixture(t);
  const first=await f.call('publish',publish('Remove',marker));
  const other=await f.call('publish',publish('Keep',survivor));
  const b=await f.call('backup',{type:'Lightweight'});
  const manifest=join(bundlePath(f.project,b.backupId),'manifest.json'), bytes=read(manifest);
  fs.writeFileSync(manifest,'{}');
  const result=await f.call('erase',{knowledgeId:first.knowledge_id,apply:true},approved);
  assert.deepEqual([result.accessBlocked,result.cleaned,result.remaining],[true,false,1]);
  await assert.rejects(f.call('show',{value:first.id}),/CLEANUP_INCOMPLETE/);
  fs.writeFileSync(manifest,bytes);
  assert.equal((await f.call('cleanup')).cleaned,true);
  assert.equal((await f.call('show',{value:other.id})).result[0].text,survivor);
  noMarker(f.profile);
});

test('S16 lost registry never auto-imports isolated reconstruction',async t=>{
  const f=fixture(t);
  await f.call('publish',publish('First',survivor));
  await f.close();
  fs.unlinkSync(f.db); fs.unlinkSync(join(f.registry,'deletions.json'));
  f.open();
  await assert.rejects(f.call('status'),/DELETION_REGISTRY_UNVERIFIED/);
  fs.writeFileSync(join(f.root,'README.md'),'Alpha\nBeta');
  const q={apply:true,sources:[1,2].map(n=>({path:'README.md',start:n,end:n}))};
  await assert.rejects(f.call('reconstruct',q),/APPROVAL/);
  const isolated=await f.call('reconstruct',q,approved);
  assert.ok(isolated.warning.includes('Deleted'));
  assert.ok(isolated.candidates.every(x=>x.state==='CANDIDATE'));
  const select=selected=>f.call('reconstruct',{apply:true,reviewId:isolated.reviewId,selected},approved);
  assert.deepEqual((await select([])).approvedForReview,[]);
  await assert.rejects(select([isolated.candidates[1].id]),/ALREADY_DECIDED/);
  const next=await f.call('reconstruct',q,approved);
  const chosen=await f.call('reconstruct',{apply:true,reviewId:next.reviewId,selected:[next.candidates[1].id]},approved);
  assert.deepEqual(chosen.approvedForReview.map(x=>x.text),['Beta']);
  assert.ok(!fs.existsSync(f.db));
});

test('S17 linked Git trees share schema, preserve per-tree mode, ADR protection and colliding results',async t=>{
  let branch;
  const f=fixture(t,(root,dir)=>{
    const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});
    git('init','-q','-b','main');
    git('-c','user.name=Synthetic','-c','user.email=synthetic@example.invalid','commit','--allow-empty','-qm','Initial fixture');
    branch=join(dir,'feature worktree');
    git('worktree','add','-qb','feature',branch);
    for(const [tree,name] of [[root,'main'],[branch,'feature']]) {
      legacy(tree,'Notes on '+name+'\n','Reported intent in '+name);
      fs.mkdirSync(join(tree,'.orca-pod/reports'));
      fs.writeFileSync(join(tree,'.orca-pod/reports/retain.md'),'Review');
      fs.writeFileSync(join(tree,'.orca-pod/memory/.index/private.txt'),'User file');
      fs.writeFileSync(join(tree,'AGENTS.md'),'Manual team instructions\n');
      assert.equal(resolveProject(tree).status,'legacy');
    }
    fs.appendFileSync(join(root,'.orca-pod/memory/MEMORY.md'),'- [Routing](deltas/0001-routing.md) — Decision\n');
    fs.writeFileSync(join(root,'.orca-pod/memory/deltas/0001-routing.md'),[
      '---','type: delta','status: accepted','date: 2026-01-03','commit: null','tags: []','related: []','---',
      '# ADR-0001: Routing','## Context','Low signal.','## Decision','Defer retries.','## Consequences','Longer wait.',''
    ].join('\n'));
    if (process.env.ORCA_RECOVERY_E5) {
      for (const sub of ['models/G_E5','runtime']) fs.cpSync(join(process.env.ORCA_RECOVERY_E5,sub),
        join(process.env.ORCA_MODEL_HOME,sub),{recursive:true,mode:fs.constants.COPYFILE_FICLONE});
    }
    saveSelection(branch,{mode:'local',id:'e5-small',preference:'cpu',device:'cpu'});
    const preview=previewMigration(root);
    assert.deepEqual(preview.trees.map(x=>x.setting.mode),['basic','local']);
    assert.ok(!fs.existsSync(join(homedir(),'.orca-pod')));
  });
  const result=await measured(t,'S17','migration',()=>f.call('migrate',{apply:true}));
  assert.equal(result.phase,'complete');
  assert.equal(result.trees.length,2);
  assert.equal(result.diagnostics[0].mode,'basic');
  assert.equal(result.diagnostics[1].selection,'local');
  if (process.env.ORCA_RECOVERY_E5) {
    assert.equal(result.diagnostics[1].mode,'local',result.diagnostics[1].reason);
    assert.ok(result.diagnostics[1].vectors>=2);
  } else {
    assert.equal(result.diagnostics[1].mode,'basic');
    assert.match(result.diagnostics[1].reason,/missing/);
  }
  assert.deepEqual(result.trees.map(x=>x.records),[1,1]);
  for(const tree of [f.root,branch]) {
    assert.ok(!fs.existsSync(join(tree,'.orca-pod/memory/MEMORY.md')));
    assert.equal(fs.readFileSync(join(tree,'.orca-pod/memory/.index/private.txt'),'utf8'),'User file');
    assert.equal(fs.readFileSync(join(tree,'.orca-pod/reports/retain.md'),'utf8'),'Review');
    assert.match(fs.readFileSync(join(tree,'AGENTS.md'),'utf8'),/^Manual team instructions\n/);
  }
  assert.equal((await f.call('migrate',{apply:true})).index,'unchanged');
  assert.equal((await f.call('status')).result.setting.mode,'basic');
  assert.equal((await f.call('status',{},resolveProject(branch))).result.setting.mode,'local');
  const db=new DatabaseSync(f.db,{readOnly:true});
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM tasks').get().n,2);
    assert.equal(db.prepare("SELECT count(*) n FROM knowledge WHERE retention='PERMANENT'").get().n,3);
    assert.equal(db.prepare("SELECT count(*) n FROM applicability WHERE flags LIKE '%USER_CONFIRMED%'").get().n,0);
    assert.equal(db.prepare("SELECT count(*) n FROM migration_sources").get().n,result.imported);
  } finally { db.close(); }
  t.diagnostic(JSON.stringify({diagnostics:result.diagnostics.map(({treeId,...d})=>d),trees:result.trees.map(({mode,files,records})=>({mode,files,records})),imported:result.imported}));
});

for (const stage of ['migration-inventory','migration-prepared','before-commit','after-commit','migration-imported',
  'migration-switched','migration-cleaned']) test('S18 resume after '+stage,async t=>{
  const f=fixture(t,root=>legacy(root,survivor));
  await assert.rejects(f.call('migrate',{apply:true},fail(stage)),/Interrupted/);
  if (stage!=='migration-cleaned') assert.ok(fs.existsSync(join(f.root,'.orca-pod/memory/activeContext.md')));
  await f.close(); f.open();
  const result=await f.call('migrate',{apply:true});
  assert.equal(result.phase,'complete');
  assert.equal((await f.call('status')).result.sources,1);
  const added=await f.call('publish',publish('Post migration','Verified post migration'));
  assert.equal((await f.call('migrate',{apply:true})).index,'unchanged');
  assert.equal((await f.call('restore',{backupId:result.after,apply:true},approved)).lost,0);
  assert.equal((await f.call('show',{value:added.id})).result[0].text,'Verified post migration');
  assert.ok(!fs.existsSync(join(f.root,'.orca-pod/memory')));
});

test('S18 changed legacy source blocks commit and is retained for comparison on the next manual invocation',async t=>{
  const f=fixture(t,root=>legacy(root,survivor));
  const path=join(f.root,'.orca-pod/memory/activeContext.md');
  await assert.rejects(f.call('migrate',{apply:true},{fault(stage){
    if (stage==='migration-prepared') fs.appendFileSync(path,'\nNew edit.\n');
  }}),/SOURCE_CHANGED/);
  assert.match(fs.readFileSync(path,'utf8'),/New edit/);
  assert.equal((await f.call('status')).result.sources,0);
  assert.equal((await f.call('migrate',{apply:true})).imported,2);
});

test('S12 incompatible schema is never replaced with an empty database or an older snapshot',async t=>{
  const f=fixture(t);
  await f.call('publish',publish('Protected',survivor));
  await f.close();
  const future=new DatabaseSync(f.db);
  future.exec('PRAGMA user_version=9'); future.close();
  f.open();
  await assert.rejects(f.call('status'),/UNSUPPORTED_SCHEMA/);
  const check=new DatabaseSync(f.db,{readOnly:true});
  assert.equal(check.prepare('PRAGMA user_version').get().user_version,9);
  check.close();
});

test('S13 explicit partial recovery only with confirmed loss and a verified registry',async t=>{
  const f=fixture(t);
  await f.call('publish',publish('Keep',survivor));
  const b=await f.call('backup');
  await f.call('publish',publish('Later','A second fact'));
  await f.close();
  const ack=witness(f.project,'ack');
  fs.unlinkSync(join(f.tail,ack.base+'-'+ack.event+'.changeset'));
  fs.unlinkSync(f.db);
  f.open();
  const preview=await f.call('restore',{backupId:b.backupId});
  assert.equal(preview.possibleLoss,1);
  const options={backupId:b.backupId,generation:preview.generation,partial:true,apply:true};
  await assert.rejects(f.call('restore',options),/EXPLICIT_PARTIAL_RESTORE_REQUIRED/);
  const actual=await f.call('restore',options,approved);
  assert.equal(actual.lost,1);
  assert.equal((await f.call('status')).result.sources,1);
});

test('S15 a temporarily detached backup is tracked independently of the visible backup folder',async t=>{
  const f=fixture(t);
  const v=await f.call('publish',publish('Remove',marker));
  const b=await f.call('backup');
  const src=bundlePath(f.project,b.backupId);
  const away=join(f.profile,'off-line');
  fs.renameSync(src,away);
  const erasure=await f.call('erase',{knowledgeId:v.knowledge_id,apply:true},approved);
  assert.equal(erasure.cleaned,false);
  fs.renameSync(away,src);
  assert.equal((await f.call('cleanup')).cleaned,true);
  noMarker(f.profile);
});

test('S14 only a new verified user event can renew an erased preference at the same coordinate',async t=>{
  const f=fixture(t);
  const put=(source,day,method='user')=>f.call('publish',{subject:'theme',text:'Setting '+source,scope,
    evidence:[{source,revision:source,origin:'preference',fragmentId:'theme',method,observedAt:'2026-01-0'+day}]},approved);
  const v=await put('first',1);
  await f.call('erase',{apply:true,knowledgeId:v.knowledge_id,observedAt:'2026-01-04'},approved);
  await assert.rejects(put('late',2),/DELETED_FRAGMENT/);
  await assert.rejects(put('first',5),/DELETED_FRAGMENT/);
  await assert.rejects(put('new',5,'imported'),/DELETED_FRAGMENT/);
  const fresh=await put('new',6);
  assert.equal(fresh.state,'ACTIVE');
  assert.ok(!(await f.call('show',{value:fresh.id})).result[0].flags.includes('USER_CONFIRMED'));
});

for (const stage of ['before-database-switch','after-database-switch']) test('S13 restore response lost '+stage,async t=>{
  const f=fixture(t);
  await f.call('publish',publish('First',survivor));
  const b=await f.call('backup');
  const q={apply:true,backupId:b.backupId,operationId:'restore-1'};
  await assert.rejects(f.call('restore',q,{...approved,...fail(stage)}),/Interrupted/);
  const retried=await f.call('restore',q,approved);
  assert.equal(retried.generation,2);
  assert.equal((await f.call('status')).result.generation,2);
});

test('Q12 engine rolls back SQLITE_FULL, retries same operation once and retains the previous point',async t=>{
  const f=fixture(t);
  await f.call('publish',publish('Keep',survivor));
  const baseline=await f.call('status');
  // Set a real SQLite page ceiling on this connection only. No disk exhaustion
  // or replacement of SQLite's commit/error handling is necessary.
  const real=DatabaseSync.prototype.exec;
  const input={...publish('Long','Recover '+('many words '.repeat(10000))),operationId:'quota'};
  let target;
  try {
    DatabaseSync.prototype.exec=function(sql) {
      if(sql==='BEGIN IMMEDIATE') {
        target=this;
        const n=this.prepare('PRAGMA page_count').get().page_count;
        real.call(this,'PRAGMA max_page_count='+n);
      }
      return real.call(this,sql);
    };
    await assert.rejects(f.call('publish',input),err=>err.errcode===13);
  } finally {
    DatabaseSync.prototype.exec=real;
    target?.exec('PRAGMA max_page_count=1000000');
  }
  assert.equal((await f.call('status')).result.event,baseline.result.event);
  assert.equal((await f.call('show',{value:'quota'})).result.length,0);
  assert.equal((await f.call('publish',input)).event,baseline.result.event+1);
  assert.equal((await f.call('publish',input)).replayed,true);
  assert.equal((await f.call('lint')).ok,true);
});

test('S14 replay of detached Wiki export does not reenter search or a new backup',async t=>{
  const f=fixture(t);
  const old=await f.call('publish',publish('First',marker));
  const file=join(f.wiki,old.knowledge_id+'.md');
  const bytes=read(file);
  await f.call('erase',{apply:true,knowledgeId:old.knowledge_id},approved);
  fs.writeFileSync(file,bytes);
  await assert.rejects(f.call('show',{value:old.id}),/RETIRED_WIKI_EXPORT/);
  await assert.rejects(f.call('backup'),/RETIRED_WIKI_EXPORT/);
  assert.equal((await f.call('cleanup')).cleaned,false);
  fs.unlinkSync(file);
  assert.equal((await f.call('cleanup')).cleaned,true);
  noMarker(f.profile);
});

test('S14 three histories distinguish absent, erased and retained while a neighbor remains',async t=>{
  const f=fixture(t);
  const put=await f.call('publish',publish('Neighbor',survivor));
  const count=async()=> (await f.call('search',{value:marker,history:true})).result.filter(v=>v.text===marker).length;
  assert.equal(await count(),0);
  const added=await f.call('publish',publish('Frequency',marker));
  assert.equal(await count(),1);
  const outcome=await measured(t,'S14','erase',()=>f.call('erase',{apply:true,knowledgeId:added.knowledge_id},approved));
  assert.equal(outcome.cleaned,true);
  assert.equal(await count(),0);
  assert.equal((await f.call('show',{value:put.id})).result[0].text,survivor);
  noMarker(f.profile);
});

test('S17 reviewed source spans require full coverage and survive exact source attribution',async t=>{
  const f=fixture(t,root=>legacy(root,'Left fact and right fact.'));
  const path='.orca-pod/memory/activeContext.md';
  const from=fs.readFileSync(join(f.root,path),'utf8').indexOf('Left fact');
  const annotation={treeId:f.project.treeId,path,fragment:'offset:'+from,parts:[{text:'Left fact'}]};
  await assert.rejects(f.call('migrate',{apply:true,annotations:[annotation]}),/INCOMPLETE_AGENT_MAPPING/);
  annotation.parts.push({text:' and right fact.',subject:'Right'});
  const result=await f.call('migrate',{apply:true,annotations:[annotation]});
  assert.equal(result.inventory.find(obj=>obj.path===path).versions.length,2);
  assert.ok(result.inventory.every(obj=>obj.versions.length || obj.reason));
});

const item=(text,note)=>({kind:'fact',basis:'observed',text,sources:[{kind:'conversation',reference:'fixture',note}]});
const taskRecord=(text)=>({
  schemaVersion:1,taskId:'same',mode:'standalone',title:'Private title '+marker,summary:'Paraphrase '+marker,
  outcome:'partial',verification:'self-checked',tags:[marker],items:[item(text,'Source note '+marker),
    item(survivor,'Independent evidence')],supersedes:[]
});
for(const migrated of [false,true]) test('S14 linked task notes and summary are removed without losing the second item, legacy='+migrated,async t=>{
  const text='First claim to remove.';
  const record=taskRecord(text);
  const f=fixture(t,root=>{
    if(!migrated) return;
    legacy(root);
    fs.writeFileSync(join(root,'.orca-pod/memory/records/same.json'),
      JSON.stringify({...record,recordedAt:'2026-01-03T00:00:00.000Z'}));
  });
  const copies=[];
  let target,other;
  if(migrated) {
    const m=await f.call('migrate',{apply:true});
    copies.push(m.before,m.after);
    target=(await f.call('search',{value:'First claim',candidates:true})).result.find(v=>v.text===text);
    other=(await f.call('search',{value:'Neighbor',candidates:true})).result.find(v=>v.text===survivor);
  } else {
    target=await f.call('publish',publish('First',text));
    other=await f.call('publish',publish('Second',survivor));
    await f.call('task',{record,versions:[target.id,other.id],operationId:'entry'});
  }
  copies.push((await f.call('backup',{type:'Lightweight'})).backupId);
  const erased=await f.call('erase',{apply:true,knowledgeId:target.knowledge_id},approved);
  assert.equal(erased.cleaned,true,JSON.stringify(erased));
  const check=payload=>{
    assert.equal(payload.title,'[DELETED]');
    assert.equal(payload.items[0].text,'[DELETED]');
    assert.deepEqual(payload.items[1],record.items[1]);
  };
  for (const backupId of copies) {
    const {manifest}=await f.call('verify',{backupId});
    await f.call('restore',{backupId,apply:true},approved);
    if(manifest.legacy) {
      const file=manifest.files.find(row=>row.name.endsWith('same.json'));
      check(JSON.parse(read(join(bundlePath(f.project,backupId),file.name))));
    }
    const card=(await f.call('tasks')).result[0];
    assert.deepEqual(card.versions,[{version_id:other.id}].map(v=>Object.assign(Object.create(null),v)));
    assert.equal(card.summary,'[DELETED]');
    const db=new DatabaseSync(f.db,{readOnly:true});
    try {
      check(JSON.parse(db.prepare('SELECT payload FROM tasks').get().payload));
      if(!migrated) assert.equal(db.prepare("SELECT hash FROM operations WHERE id='entry'").get().hash,null);
    } finally { db.close(); }
    assert.equal((await f.call('show',{value:other.id,candidates:true})).result[0].text,survivor);
    noMarker(f.profile);
  }
  const last=await f.call('erase',{apply:true,knowledgeId:other.knowledge_id},approved);
  assert.equal(last.cleaned,true,JSON.stringify(last));
  for (const name of walk(f.profile)) assert.ok(!read(join(f.profile,name)).includes('Independent evidence'),name);
});

test('S14 secondary quotations in facts, history, titles, evidence and pending metadata are scrubbed',async t=>{
  const f=fixture(t);
  const target=await f.call('publish',publish('First',marker));
  const ref='Quote '+marker;
  await f.call('attribute',{name:'example',definition:ref,type:'string',aliases:['second'+marker]});
  const keep=await f.call('publish',{...publish(ref,survivor,ref),rationale:ref,attributes:{example:ref}});
  const before=await f.call('backup',{type:'Full'});
  const result=await f.call('erase',{apply:true,knowledgeId:target.knowledge_id},approved);
  assert.equal(result.cleaned,true,JSON.stringify(result));
  for(const copy of [null,before.backupId]) {
    if(copy) await f.call('restore',{backupId:copy,apply:true},approved);
    assert.ok((await f.call('lint')).ok);
    const v=(await f.call('show',{value:keep.id,detail:'verification'})).result[0];
    assert.equal(v.text,survivor);
    assert.equal(v.subject,'Quote [DELETED]');
    noMarker(f.profile);
    const compact=marker.toLowerCase().replaceAll('-','');
    for (const name of walk(f.profile)) assert.ok(!read(join(f.profile,name)).includes(compact),name);
  }
});

for(const index of [true,false]) for(const phase of ['wiki-before-capture','wiki-after-capture']) {
  test('S05 editor save survives '+phase+', index='+index,async t=>{
    const f=fixture(t);
    const old=await f.call('publish',publish('Entry','Prior statement'));
    await f.call('wiki');
    const page=join(f.wiki,index?'index.md':old.knowledge_id+'.md');
    const prior=read(page).toString();
    const editor='A concurrent edit';
    const host={fault(stage,file){
      if(stage!==phase||file!==page) return;
      fs.writeFileSync(page+'.editor',editor);
      fs.renameSync(page+'.editor',page);
    }};
    if(index) {
      await f.call('publish',publish('New',survivor));
      await assert.rejects(f.call('wiki',{},host),/Concurrent Wiki edit|EEXIST/);
    } else {
      const current=await f.call('publish',{...publish('Entry',survivor),expectedVersion:old.id,
        relation:'SUPERSEDES',reason:'Verified change'},host);
      assert.equal(current.wiki.pending,true);
      assert.equal((await f.call('show',{value:current.id})).result[0].text,survivor);
    }
    assert.equal(read(page).toString(),editor);
    if(phase==='wiki-after-capture') assert.equal(read(page+'.previous').toString(),prior);
  });
}

test('S14 Wiki generated conflict variant is removed, an edited variant holds the barrier',async t=>{
  const f=fixture(t);
  const old=await f.call('publish',publish('Entry','Prior statement'));
  const page=join(f.wiki,old.knowledge_id+'.md');
  const bytes=read(page);
  fs.writeFileSync(page,'Editor copy');
  await f.call('publish',{...publish('Entry',marker),expectedVersion:old.id,relation:'SUPERSEDES',reason:'Verified change'});
  const proposal=join(f.wiki,fs.readdirSync(f.wiki).find(name=>name.endsWith('.proposal.md')));
  const generated=read(proposal);
  fs.appendFileSync(proposal,'Additional editor copy');
  fs.writeFileSync(page,bytes);
  const erase=await f.call('erase',{apply:true,knowledgeId:old.knowledge_id},approved);
  assert.equal(erase.reason,'WIKI_EDIT_REQUIRES_RESOLUTION');
  assert.match(read(proposal).toString(),/Additional editor copy/);
  await assert.rejects(f.call('show',{value:old.id}),/CLEANUP_INCOMPLETE/);
  fs.writeFileSync(proposal,generated);
  assert.ok((await f.call('cleanup')).cleaned);
  assert.ok(!fs.existsSync(proposal));
  assert.equal((await f.call('status')).result.cleanup,'CLEAN');
  noMarker(f.profile);
});

test('S14 protected restore variants preserve an editor save and generated copies can be cleaned',async t=>{
  const f=fixture(t);
  const old=await f.call('publish',publish('Entry',marker));
  const page=join(f.wiki,old.knowledge_id+'.md');
  const bytes=read(page);
  const {backupId}=await f.call('backup');
  fs.writeFileSync(page,'Editor copy');
  await f.call('restore',{backupId,apply:true},approved);
  const copy=page+'.recovered-'+backupId;
  assert.deepEqual(read(copy),bytes);
  fs.writeFileSync(copy,'Second editor copy');
  await f.call('restore',{backupId,apply:true},approved);
  assert.equal(read(page).toString(),'Editor copy');
  assert.equal(read(copy).toString(),'Second editor copy');
  assert.equal(walk(f.wiki).filter(name=>name.startsWith(old.knowledge_id)).length,3);
  const erase=await f.call('erase',{apply:true,knowledgeId:old.knowledge_id},approved);
  assert.equal(erase.reason,'WIKI_EDIT_REQUIRES_RESOLUTION');
  fs.writeFileSync(page,bytes); fs.writeFileSync(copy,bytes);
  assert.ok((await f.call('cleanup')).cleaned);
  noMarker(f.profile);
});

test('S14 exact parts in one migrated task item can be deleted independently',async t=>{
  const joined=marker+' '+survivor, path='.orca-pod/memory/records/same.json';
  const f=fixture(t,root=>legacy(root,'',joined));
  const result=await f.call('migrate',{apply:true,annotations:[
    {treeId:f.project.treeId,path,fragment:'item:0',parts:[{text:marker+' '},{text:survivor}]}
  ]});
  const target=(await f.call('search',{value:marker,candidates:true})).result.find(v=>v.text===marker);
  const erase=await f.call('erase',{apply:true,knowledgeId:target.knowledge_id},approved);
  assert.ok(erase.cleaned);
  const archived=JSON.parse(read(join(bundlePath(f.project,result.before),f.project.treeId,path)));
  assert.equal(archived.items[0].text,survivor);
  assert.equal(archived.items[0].sources[0].note,'[DELETED]');
  await f.call('restore',{backupId:result.after,apply:true},approved);
  assert.equal((await f.call('search',{value:'Neighbor',candidates:true})).result[0].text,survivor);
  noMarker(f.profile);
});

test('M8 bounded replacement, identical timestamps and a new lineage after expiry',async t=>{
  const f=fixture(t);
  const a=await f.call('publish',{...publish('Rule','Original'),validFrom:'2025-01-01'});
  const selected={platform:'Android'};
  const overwrite=(prev,text,validFrom,validTo)=>f.call('publish',{
    ...publish('Rule',text),expectedVersion:prev.id,scope:selected,relation:'SUPERSEDES',reason:'Change',validFrom,validTo
  });
  const b=await overwrite(a,'Temporary','2025-02-01','2025-03-01');
  const current=async(at,knownAt)=> (await f.call('recent',{scope:selected,at,knownAt})).result.map(x=>x.text);
  assert.deepEqual(await current('2025-01-31'),['Original']);
  assert.deepEqual(await current('2025-02-01'),['Temporary']);
  assert.deepEqual(await current('2025-02-01',a.event),['Original']);
  assert.deepEqual(await current('2025-03-01'),['Original']);
  await overwrite(a,'Second','2025-04-01');
  assert.deepEqual(await current('2025-02-18',b.event),['Temporary']);
  assert.deepEqual(await current('2025-04-01'),['Second']);
  const old=await f.call('publish',{...publish('Separate','First'),validFrom:'2026-01-01'});
  const next=await f.call('publish',{...publish('Separate','Second'),validFrom:'2026-01-01',expectedVersion:old.id,
    reason:'Effective now',relation:'SUPERSEDES'});
  const read=async knownAt=>(await f.call('show',{value:old.knowledge_id,knownAt,at:'2026-01-01'})).result.map(x=>x.id);
  assert.deepEqual(await read(old.event),[old.id]);
  assert.deepEqual(await read(next.event),[next.id]);
  for(const body of [{validFrom:'2025-02-30'},{validFrom:'2026-01-01',validTo:'2026-01-01'}])
    await assert.rejects(f.call('publish',{...publish('Bad','Invalid'),...body}),/Invalid/);
});

test('M8 no false confirmation or implicit conflict across disjoint intervals and scopes',async t=>{
  const f=fixture(t);
  const put=(text,q={})=>f.call('publish',{...publish('Guard',text),...q});
  const old=await put('Enabled');
  const score=async()=> (await f.call('show',{value:old.id})).result[0].score;
  const before=await score();
  const confirm={expectedVersion:old.id,relation:'CONFIRMS'};
  await assert.rejects(put('Disabled',confirm),/does not match/);
  await assert.rejects(put('Enabled',confirm),/independent/);
  await assert.rejects(put('Enabled',{...confirm,relation:'UNKNOWN'}),/Unknown relation/);
  const evidence=[{source:'new',method:'tested'}];
  await put('Enabled',{...confirm,relation:'DUPLICATES',evidence});
  assert.equal(await score(),before);
  await put('Enabled',{...confirm,evidence:[{source:'independent',method:'tested'}]});
  assert.ok(await score()>before);
  const a=await put('Prior',{validFrom:'2020-01-01',validTo:'2021-01-01'});
  const b=await put('New',{validFrom:'2021-01-01'});
  await assert.rejects(f.call('link',{src:b.id,dst:a.id,scope,type:'CONTRADICTS',reason:'Different'}),/Disjoint/);
  const d=await put('Android restriction',{scope:{platform:'Android'},relation:'CONTRADICTS',expectedVersion:old.id,reason:'Incompatible'});
  for(const platform of ['Android','iOS']) {
    const row=(await f.call('show',{value:old.id,scope:{platform}})).result[0];
    assert.equal(row.disputes.length,Number(platform==='Android'));
    assert.equal(row.flags.includes('DISPUTED'),platform==='Android');
    assert.equal(row.applicable,platform!=='Android');
  }
  assert.notEqual(d.id,old.id);
});

test('M8 branch and tree guard applies to direct operations and maintenance discovery',async t=>{
  const f=fixture(t), first={treeId:'tree-1',branch:'private',revision:'one'};
  const item=await f.call('publish',{...publish('Scoped','Local'),scope:first,kind:'hypothesis'},first);
  assert.deepEqual((await f.call('show',{value:item.id,scope:first,history:true})).result,[]);
  for(const [command,q] of [['protect',{knowledgeId:item.knowledge_id,pin:false}],
    ['erase',{apply:true,knowledgeId:item.knowledge_id}],
    ['state',{expectedVersion:item.id,scope:first,state:'ARCHIVED',reason:'Elsewhere'}]]) {
    await assert.rejects(f.call(command,q,approved),/outside scope/);
  }
  const action={profile:'Balanced',apply:true,knowledgeIds:[item.knowledge_id]};
  assert.deepEqual((await f.call('maintenance',action)).findings,[]);
  assert.equal((await f.call('maintenance',action,first)).findings[0].id,item.knowledge_id);
});

test('M8 attribute scope, incompatible units and historical values survive renaming',async t=>{
  const f=fixture(t);
  const field={name:'delay',scope:'mobile',dimension:'time',units:['s','ms'],definition:'Request delay'};
  const id=(await f.call('attribute',field)).id;
  await assert.rejects(f.call('attribute',{...field,units:['ms']}),/Incompatible/);
  await assert.rejects(f.call('attribute',{...field,name:'invalid',units:['fortnight']}),/Incompatible/);
  await assert.rejects(f.call('publish',{...publish('Limit','Old'),attributes:{[id]:{value:3,unit:'s'}}}),/Unknown/);
  const active=await f.call('publish',{...publish('Limit','Old'),attributes:{[id]:{value:3,unit:'s',scope:'mobile'}}});
  await f.call('attribute',{attributeId:id,name:'networkDelay',definition:field.definition,scope:field.scope,rename:true});
  const value=(await f.call('show',{value:active.id})).result[0].attributes[id];
  assert.equal(value.normalized,3000);
  assert.equal(value.name,'delay');
});

test('M8 resumable maintenance binds its input and visits all scopes within a tiny budget',async t=>{
  const f=fixture(t);
  const a=await f.call('publish',{...publish('Coverage','Verify'),kind:'hypothesis',
    scopes:['Android','iOS','desktop'].map(platform=>({platform}))});
  const input={profile:'Custom',apply:true,knowledgeIds:[a.knowledge_id],customMaintenance:{objects:1,operations:1,tokens:128,timeMs:2000}};
  const pages=[await f.call('maintenance',input)];
  assert.ok(pages[0].resume);
  await assert.rejects(f.call('maintenance',{...input,knowledgeIds:[],resume:pages[0].resume}),/Invalid continuation/);
  for(let i=1;i<3;i++) pages.push(await f.call('maintenance',{...input,resume:pages.at(-1).resume}));
  assert.deepEqual(pages.map(page=>page.summary.scanned),[1,1,1]);
  assert.ok(pages.every(page=>page.summary.tokens<=128 && page.findings.length===1));
  assert.equal(new Set(pages.map(page=>page.cursor)).size,3);
  assert.equal(pages.at(-1).resume,null);
});

test('M8 Deep resumes unpublished candidates without duplicate effects or a second backup',async t=>{
  const f=fixture(t);
  const input={profile:'Deep',apply:true,candidates:[publish('A','A'.repeat(9000)),publish('B','B'.repeat(9000))]};
  const a=await f.call('maintenance',input);
  assert.ok(a.resume);
  assert.equal(a.summary.candidateIndex,1);
  const b=await f.call('maintenance',{...input,resume:a.resume});
  assert.equal(b.resume,null);
  assert.equal(a.summary.backupId,b.summary.backupId);
  assert.equal((await f.call('status')).result.sources,2);
});

for(const accepted of [false,true]) test('S16 total loss keeps separately approved Git, code, Wiki and structural sources isolated, accepted='+accepted,async t=>{
  const f=fixture(t,root=>{
    const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});
    git('init','-q','-b','main');
    fs.writeFileSync(join(root,'README.md'),'Test recovery source');
    fs.writeFileSync(join(root,'route.js'),'export function routePacket(code) { return code + 2; }\n');
    git('add','README.md','route.js');
    git('-c','user.name=Synthetic','-c','user.email=synthetic@example.invalid','commit','-qm','Initial fixture');
    if(process.env.ORCA_TEST_GRAPHIFY) {
      execFileSync(process.env.ORCA_TEST_GRAPHIFY,['update','.'],{cwd:root,timeout:60000,stdio:'pipe'});
      t.diagnostic('Real Graphify '+execFileSync(process.env.ORCA_TEST_GRAPHIFY,['--version'],{cwd:root,encoding:'utf8'}).trim());
    } else {
      fs.mkdirSync(join(root,'graphify-out'));
      fs.writeFileSync(join(root,'graphify-out/graph.json'),JSON.stringify({nodes:[{name:'routePacket'}],links:[]}));
      t.diagnostic('Structural fixture only');
    }
  });
  const a=await f.call('publish',publish('Local memory',marker));
  const graphLine=read(join(f.root,'graphify-out/graph.json')).toString().split('\n').findIndex(line=>line.includes('routePacket'))+1;
  assert.ok(graphLine>0);
  const sources=[{path:'README.md'},{path:'route.js'},{kind:'wiki',path:a.knowledge_id+'.md',start:4,end:4},
    {kind:'graphify',path:'graphify-out/graph.json',start:graphLine,end:graphLine}].map(s=>({start:1,end:1,...s}));
  const q={apply:true,sources};
  await assert.rejects(f.call('reconstruct',q,approved),/REQUIRES_LOSS/);
  await f.close();
  fs.unlinkSync(f.db);
  for(const area of [f.registry,f.backups]) fs.unlinkSync(join(area,'deletions.json'));
  f.open();
  await assert.rejects(f.call('status'),/DELETION_REGISTRY_UNVERIFIED/);
  const review=await f.call('reconstruct',q,approved);
  assert.equal(review.candidates.length,4);
  assert.ok(review.candidates.every(x=>x.state==='CANDIDATE'&&!x.flags&&!x.rationale));
  assert.equal(review.candidates[2].text,marker);
  assert.match(review.candidates[3].text,/routePacket/);
  const select={apply:true,reviewId:review.reviewId,selected:accepted?[review.candidates[1].id]:[]};
  await assert.rejects(f.call('reconstruct',select,{...approved,treeId:'peer'}),/WRONG_RECONSTRUCTION_TREE/);
  if(accepted) {
    const file=join(f.root,'route.js'), prior=read(file);
    fs.appendFileSync(file,'// changed');
    await assert.rejects(f.call('reconstruct',select,approved),/SOURCE_CHANGED/);
    fs.writeFileSync(file,prior);
  }
  const decision=await f.call('reconstruct',select,approved);
  assert.deepEqual(decision.approvedForReview.map(x=>x.id),select.selected);
  assert.equal(decision.imported,0);
  assert.deepEqual(await f.call('reconstruct',select,approved),decision);
  assert.ok(!fs.existsSync(f.db));
  noMarker(join(f.profile,'.orca-pod','reconstruction'));
});

test('S18 edit between commit and switch is preserved, verified retry survives repeated setup',async t=>{
  const f=fixture(t,root=>legacy(root,survivor));
  const file=join(f.root,'.orca-pod/memory/activeContext.md'), prior=read(file);
  await assert.rejects(f.call('migrate',{apply:true},{fault(stage){
    if(stage==='migration-imported') fs.appendFileSync(file,'\nConcurrent change.');
  }}),/LEGACY_SOURCE_CHANGED/);
  assert.match(read(file).toString(),/Concurrent change/);
  await assert.rejects(f.call('recent'),/MIGRATION_REQUIRED/);
  await f.close(); f.open();
  await assert.rejects(f.call('migrate',{apply:true}),/LEGACY_SOURCE_CHANGED/);
  fs.copyFileSync(file,join(f.root,'unmerged.md'));
  fs.writeFileSync(file,prior);
  assert.equal((await f.call('migrate',{apply:true})).phase,'complete');
  const current=(await f.call('status')).result.setting;
  await f.close();
  const {buildYaml}=await import('../skills/orca-pod-setup/scripts/pipeline-form.mjs');
  const {memoryReceipt,applySetupMemory}=await import('../skills/orca-pod-setup/scripts/setup-memory.mjs');
  const {request}=await import('../skills/orca-pod/scripts/store/client.mjs');
  const role={provider:'',model:'claude-code:opus',thinking:'high',useSubagents:false,subagents:[]};
  const yaml=buildYaml({activeProfile:'main',language:'en',profiles:[{name:'main',defaultProvider:'claude-code',
    maxSubagents:6,roles:{planner:role,implementer:role}}]});
  fs.writeFileSync(join(f.root,'.orca-pod/orca-pod.yaml'),yaml);
  try {
    for(let i=0;i<2;i++) {
      const receipt=memoryReceipt(f.root,current,'basic',yaml);
      assert.equal((await applySetupMemory(f.root,'basic',receipt)).status,'ready');
      assert.ok(!fs.existsSync(join(f.root,'.orca-pod/memory')));
    }
    assert.equal((await request(f.root,{command:'status'})).result.sources,1);
    assert.match(read(join(f.root,'unmerged.md')).toString(),/Concurrent change/);
  } finally {await request(f.root,{command:'close'}); await new Promise(resolve=>setTimeout(resolve,150));}
});

test('adaptive utility is scoped, transactional, replayable and erased with its version',async t=>{
  const f=fixture(t);
  await f.call('init');
  const v=await f.call('publish',publish('Wheel','Wheel geometry uses a locked profile.'));
  const query={value:'wheel geometry',detail:'adaptive',explain:true};
  const get=async(host={})=>(await f.call('search',query,host)).result[0];
  const {receipt}=await get();
  assert.ok(receipt);
  const item={receipt,used:true,located:true,avoided:true,solved:true,tokens:39};
  const q={operationId:randomUUID(),items:[item]};
  await assert.rejects(f.call('utility',q,{task:'other'}),/receipt/);
  await assert.rejects(f.call('utility',q,{agent:'other'}),/receipt/);
  await assert.rejects(f.call('utility',q,{role:'planner'}),/READ_ONLY/);
  await assert.rejects(f.call('utility',{items:[item,item]}),/receipt/);
  await assert.rejects(f.call('utility',{items:[{...item,tokens:-5}]}),/Invalid utility/);
  const result=await f.call('utility',q);
  assert.equal(result.recorded,1);
  assert.equal((await f.call('utility',q)).replayed,true);
  await assert.rejects(f.call('utility',{items:[item]}),/receipt/);
  const stats=(await get()).ranks.utility;
  assert.equal(stats.measured,1);
  assert.equal(stats.tokens,39);
  assert.equal(stats.avoided,1);
  assert.ok(stats.bytes>0);
  assert.ok(!(await get({role:'planner'})).receipt);
  const cut=await f.call('review',{files:[]},{role:'reviewer'});
  const reviewed=await f.call('search',{...query,reviewId:cut.reviewId},{role:'reviewer'});
  assert.ok(!reviewed.result[0].receipt && !reviewed.result[0].ranks.utility);
  await f.close();
  fs.unlinkSync(f.db);
  f.open();
  assert.deepEqual((await get()).ranks.utility,stats);
  const cleanup=await f.call('erase',{apply:true,knowledgeId:v.knowledge_id},approved);
  assert.ok(cleanup.cleaned,JSON.stringify(cleanup));
  await f.close();
  const db=new DatabaseSync(f.db,{readOnly:true});
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM utility_events').get().n,0);
    assert.equal(db.prepare('SELECT count(*) n FROM search_receipts').get().n,0);
  } finally {db.close();}
});

test('adaptive usage affects only optional ordering and maintenance findings',async t=>{
  const f=fixture(t);
  await f.call('init');
  const a=await f.call('publish',publish('Wheel guide','Wheel size guide.'));
  const b=await f.call('publish',publish('Wheel proof','Wheel size proof.'));
  const q={value:'wheel size',detail:'adaptive',work:'investigate',explain:true};
  const get=async()=>(await f.call('search',q)).result;
  const [first,second]=await get();
  assert.deepEqual(new Set([first.id,second.id]),new Set([a.id,b.id]));
  for(let i=0;i<3;i++){
    const items=(await get()).map(({id,receipt})=>({receipt,used:id===second.id,
      incorrect:id===first.id,solved:true,located:id===second.id}));
    await f.call('utility',{items});
  }
  assert.equal((await get())[0].id,second.id);
  const review=await f.call('maintenance',{profile:'Balanced',apply:true});
  assert.ok(review.findings.some(v=>v.version===first.id && v.utility.incorrect===3));
  assert.equal((await f.call('show',{value:first.id})).result[0].applicable,true);
  const guard=await f.call('publish',{...publish('Wheel policy','Wheel policy overrides.'),kind:'requirement'});
  assert.equal((await get())[0].id,guard.id);
});

test('migration preserves missing references per item and maintenance suggests Git renames without trusting them',async t=>{
  const old='old file [1].ts', next='new file.ts';
  const git=(root,...args)=>execFileSync('git',['-C',root,'-c','user.name=Test','-c','user.email=test@example.invalid',...args],{stdio:'pipe'});
  const f=fixture(t,root=>{
    git(root,'init','-q');
    fs.writeFileSync(join(root,old),'export const answer = 42;\n');
    git(root,'add','--',old);git(root,'commit','-qm','Initial');
    git(root,'mv',old,next);git(root,'commit','-qm','Move');
    legacy(root,'','A migrated assertion.');
    const path=join(root,'.orca-pod/memory/records/same.json');
    const data=JSON.parse(fs.readFileSync(path));
    data.items.push({...data.items[0],text:survivor});
    data.items[0].sources=[old,'gone.ts'].map(path=>({kind:'file',path,note:'Historical reference'}));
    fs.writeFileSync(path,JSON.stringify(data));
    const tree=previewMigration(root).trees[0];
    assert.deepEqual(tree.missingSources.map(x=>x.source),[old,'gone.ts']);
    assert.ok(tree.missingSources.every(x=>x.item===0));
  });
  const result=await f.call('migrate',{apply:true});
  assert.equal(result.trees[0].missingSources,2);
  assert.equal(result.phase,'complete');
  const q={profile:'Balanced',missingSourcesOnly:true};
  const preview=await f.call('maintenance',q);
  assert.equal(preview.missingSourcesOnly,true);
  const review=await f.call('maintenance',{...q,apply:true});
  assert.equal(review.findings.length,1);
  const [row]=review.findings;
  const rename=row.missingSources.find(s=>s.source===old);
  assert.equal(rename.candidate,next);
  assert.equal(rename.status,'rename-candidate');
  assert.equal(rename.commit,git(f.root,'rev-parse','HEAD').toString().trim());
  assert.equal(row.missingSources.find(s=>s.source==='gone.ts').status,'unresolved');
  const show=async id=>(await f.call('show',{value:id,candidates:true,detail:'verification',tokens:8192})).result[0];
  const version=await show(row.version);
  assert.equal(version.state,'CANDIDATE');
  assert.equal(version.applicable,false);
  assert.ok(version.flags.includes('SOURCE_MISSING')&&version.flags.includes('NEEDS_REVIEW'));
  assert.equal(version.evidence.filter(e=>!e.available).length,2);
  const all=await f.call('maintenance',{profile:'Balanced',apply:true});
  const other=all.findings.find(r=>r.version!==row.version);
  assert.equal((await show(other.version)).flags.includes('SOURCE_MISSING'),false);
  assert.equal(all.findings.find(r=>r.version===row.version).missingSources.length,2);
  fs.writeFileSync(join(f.root,'gone.ts'),'unrelated replacement');
  const again=await f.call('maintenance',{...q,apply:true});
  assert.equal(again.findings[0].missingSources.find(s=>s.source==='gone.ts').status,'present-unverified');
  assert.deepEqual((await show(row.version)).flags,version.flags);
  assert.equal((await f.call('migrate',{apply:true})).index,'unchanged');
  const db=new DatabaseSync(f.db,{readOnly:true});
  try {
    assert.equal(JSON.parse(db.prepare('SELECT payload FROM tasks').get().payload).items[0].sources[0].path,old);
  } finally {db.close();}
});

test('missing historical files do not exempt symlinks, unsafe paths or broken task records',t=>{
  const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'pod invalid reference ')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  legacy(root,'','Reviewed item');
  const path=join(root,'.orca-pod/memory/records/same.json');
  const data=JSON.parse(fs.readFileSync(path));
  fs.symlinkSync('absent',join(root,'link'),'file');
  for(const name of ['../outside','link','not-here/../../file']) {
    data.items[0].sources=[{kind:'file',path:name,note:'Unsafe'}];
    fs.writeFileSync(path,JSON.stringify(data));
    assert.throws(()=>previewMigration(root),/UNRECOGNIZED_LEGACY_MEMORY|LEGACY_SOURCE_UNAVAILABLE/);
  }
  fs.writeFileSync(path,'{');
  assert.throws(()=>previewMigration(root),/UNRECOGNIZED_LEGACY_MEMORY/);
});

test('missing pipeline reports cover the task, preserve decisions and support scoped continuation without Git',async t=>{
  const f=fixture(t,root=>{
    legacy(root);
    const record={...taskRecord('Protected decision.'),mode:'pipeline',outcome:'completed',
      pipeline:{planVersion:'1',stage:'review',reviewMode:'full',finalStage:true,
        verdict:'FINAL_APPROVED',report:'.orca-pod/reports/old-review.md'},
      recordedAt:'2026-01-03T00:00:00.000Z'};
    record.items[0].kind='decision';
    fs.writeFileSync(join(root,'.orca-pod/memory/records/same.json'),JSON.stringify(record));
    const tree=previewMigration(root).trees[0];
    assert.deepEqual(tree.missingSources,[{record:'.orca-pod/memory/records/same.json',item:null,source:record.pipeline.report}]);
  });
  const result=await f.call('migrate',{apply:true});
  assert.equal(result.trees[0].missingSources,1);
  const scope={missingSourcesOnly:true,apply:true,profile:'Custom',
    customMaintenance:{objects:1,operations:10,tokens:2048,timeMs:2000}};
  const first=await f.call('maintenance',scope);
  assert.ok(first.resume);
  assert.equal(first.summary.changed,false);
  assert.equal(first.backup,undefined);
  await assert.rejects(f.call('maintenance',{...scope,resume:first.resume,missingSourcesOnly:false}),/Invalid continuation/);
  const second=await f.call('maintenance',{...scope,resume:first.resume});
  assert.equal(second.resume,null);
  const results=[...first.findings,...second.findings];
  assert.equal(new Set(results.map(r=>r.version)).size,2);
  assert.deepEqual(results.map(r=>r.retention).sort(),['PERMANENT','PERSISTENT']);
  assert.ok(results.every(r=>r.missingSources[0].status==='no-history'));
  const [task]=(await f.call('tasks')).result;
  assert.equal(task.pipeline.verdict,'FINAL_APPROVED');
  assert.equal(task.versions.length,2);
  await assert.rejects(f.call('maintenance',{...scope,erase:[]}),/Invalid missing source review/);
  await assert.rejects(f.call('publish',{...publish('Forgery','False'),
    evidence:[{type:'legacy-file',source:'missing',method:'imported'}]}),/Reserved legacy/);
  await assert.rejects(f.call('batch',{items:Array(5001).fill({command:'publish'})}),/Invalid batch/);
});

test('migration keeps repeated page citations and a change to the missing source list aborts the transaction',async t=>{
  const f=fixture(t,root=>{
    legacy(root,'Keep this. Keep this.\n','An old reference.');
    const path=join(root,'.orca-pod/memory/records/same.json');
    const data=JSON.parse(fs.readFileSync(path));
    data.items[0].sources=[{kind:'file',path:'source.txt',note:'File before deletion'}];
    fs.writeFileSync(path,JSON.stringify(data));
  });
  await assert.rejects(f.call('migrate',{apply:true},{fault(phase){
    if(phase==='migration-prepared') fs.writeFileSync(join(f.root,'source.txt'),'restored');
  }}),/SOURCE_CHANGED_BEFORE_COMMIT/);
  assert.ok(fs.existsSync(join(f.root,'.orca-pod/memory/records/same.json')));
  const result=await f.call('migrate',{apply:true});
  assert.equal(result.trees[0].missingSources,0);
  const page=result.inventory.find(file=>file.path.endsWith('activeContext.md'));
  assert.equal(page.versions.length,2);
  assert.equal(page.versions[0].version_id,page.versions[1].version_id);
  const found=await f.call('maintenance',{apply:true,profile:'Balanced',missingSourcesOnly:true});
  assert.equal(found.findings.length,0);
  const fresh=await f.call('publish',{...publish('Checked file','restored'),evidence:[{path:'source.txt',method:'tested'}]});
  fs.unlinkSync(join(f.root,'source.txt'));
  const changed=await f.call('maintenance',{apply:true,profile:'Balanced'});
  assert.equal(changed.summary.changed,true);
  assert.equal(changed.backup.verified,true);
  assert.ok(changed.findings.some(r=>r.version===fresh.id && r.flags.includes('SOURCE_MISSING')));
});
