import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {change} from '../skills/orca-pod/scripts/store/knowledge.mjs';
import {initializeSearch, verifySearch, rebuildSearch, reindex, profiles, search,
  invalidateSearch, closeSearch, updateGraph} from '../skills/orca-pod/scripts/store/search.mjs';
import {profileLimits} from '../skills/orca-pod/scripts/store/search-profiles.mjs';
import {encoder} from '../skills/orca-pod/scripts/store/search-queue.mjs';
import {modelProfile} from '../skills/orca-pod/scripts/memory-model.mjs';

const schema = fs.readFileSync(new URL('../skills/orca-pod/scripts/store/schema.sql',import.meta.url),'utf8');

function lab(t,mode='basic') {
  const root = fs.mkdtempSync(join(tmpdir(),'pod-search-'));
  const original = {HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,ORCA_MODEL_HOME:process.env.ORCA_MODEL_HOME};
  process.env.HOME=process.env.USERPROFILE=root;
  process.env.ORCA_MODEL_HOME=(mode==='local' && process.env.ORCA_TEST_E5_HOME) || join(root,'no-model');
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  db.exec("INSERT INTO meta VALUES('test',1,0,1)");
  initializeSearch(db);
  const scope={platform:'Android'};
  const ctx={mode,setting:{mode,device:'cpu'},session:'a',task:'t1',agent:'standalone',role:'standalone',
    root,treeId:'tree',branch:'main',generation:1,projectId:'test'};
  t.after(async()=>{
    await closeSearch();
    db.close();
    for (const [k,v] of Object.entries(original)) {
      if (v===undefined) delete process.env[k];
      else process.env[k]=v;
    }
    fs.rmSync(root,{recursive:true,force:true});
  });
  function write(q) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row=db.prepare('UPDATE meta SET event=event+1 RETURNING event').get();
      const result=change(db,ctx,{scope,...q},row.event);
      db.exec('COMMIT');
      return result;
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  const publish=(subject,text,extra={})=>write({command:'publish',subject,text,
    evidence:[{source:subject,method:'tested'}],...extra});
  const read=(value,options={},host={})=>search(db,{...ctx,...host},{command:'search',value,...options});
  return {db,ctx,scope,write,publish,read};
}
test('Q02 Basic exact, aliases, identifier parts, unsafe MATCH syntax and typed units stay offline',async t=>{
  const {db,ctx,write,publish,read}=lab(t);
  const alias='время ожидания'; // ru-fixture
  write({command:'attribute',scope:'project',name:'requestTimeout',aliases:[alias],definition:'HTTP deadline',dimension:'time',units:['s','ms']});
  const input={requestTimeout:{value:30,unit:'s'}};
  const item=publish('quota','Use responseDeadline with time_budget and E_HTTP_219.',{attributes:input});
  for (const value of ['response','budget','responseDeadline','E_HTTP_219',alias,item.id,item.knowledge_id,'"response" OR (time)*']) {
    const {result,diagnostics}=await read(value,{mode:'local',vector:'always'});
    assert.equal(result[0]?.id,item.id,value);
    assert.equal(diagnostics.mode,'basic');
    assert.equal(diagnostics.encoded,0);
  }
  assert.equal((await read('',{attributes:{requestTimeout:{value:30000,unit:'ms'}}})).result[0].id,item.id);
  assert.deepEqual((await read('! ? ()')).result,[]);
  assert.equal((await reindex(db,ctx)).encoded,0);
  assert.equal(db.prepare('SELECT count(*) n FROM search_vectors').get().n,0);
  assert.deepEqual(fs.readdirSync(ctx.root),[]);
});
test('Q12 FTS failure rolls back the full operation and derived job; external content rebuild verifies',async t=>{
  const {db,publish,read}=lab(t);
  db.exec("CREATE TRIGGER broken AFTER INSERT ON search_content BEGIN SELECT RAISE(ABORT,'index failure'); END");
  assert.throws(()=>publish('rules','Prevent fanout.'),/index failure/);
  for (const table of ['versions','knowledge','evidence','support','applicability','assessments','search_content','search_chunks']) {
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0);
  }
  db.exec('DROP TRIGGER broken');
  const item=publish('rules','Prevent fanout.');
  verifySearch(db);
  db.exec("INSERT INTO search_fts(search_fts) VALUES('delete-all')");
  assert.throws(()=>verifySearch(db));
  rebuildSearch(db);
  assert.equal((await read('fanout')).result[0].id,item.id);
});
test('Q13 filter scope and snapshot before top-k; history and visible explanations are separate',async t=>{
  const {scope,read,publish}=lab(t);
  let current=publish('quota','cacheSize 1');
  const initial=current;
  for(let n=2;n<45;n++) current=publish('quota','cacheSize quota '.repeat(2)+n,
    {expectedVersion:current.id,relation:'SUPERSEDES',reason:'documented change',validFrom:new Date(Date.now()+n).toISOString()});
  publish('quota','cacheSize quota '.repeat(10),{scope:{platform:'iOS'}});
  await delay(55);
  assert.equal((await read('quota',{limit:1,scope})).result[0].id,current.id);
  assert.equal((await read('quota',{scope,knownAt:1,limit:1})).result[0].id,initial.id);
  const old=await read(initial.id,{scope,history:true,explain:true});
  assert.equal(old.result[0].state,'SUPERSEDED');
  assert.ok(old.result[0].valid_to);
  assert.equal((await read(initial.id,{scope,command:'show'})).result.length,0);
});
test('Q08 top-one cannot suppress material disputes or use confidence to settle them',async t=>{
  const {scope,read,publish}=lab(t);
  const a=publish('toggle','Enable retries.');
  const b=publish('toggle','Disable retries.',{expectedVersion:a.id,relation:'CONTRADICTS',reason:'conflicting tests'});
  const data=await read('toggle',{limit:1,scope});
  assert.equal(data.withhold,true);
  assert.equal(data.result[0].applicable,false);
  assert.deepEqual(new Set([data.disputes[0].src,data.disputes[0].dst]),new Set([a.id,b.id]));
});
test('Q13 empty and positive caches expire at the next applicability boundary without a write',async t=>{
  const {publish,read}=lab(t);
  const start=Date.now();
  t.mock.timers.enable({apis:['Date'],now:start});
  const a=publish('future','Applies in a bounded window.',{validFrom:new Date(start+1000).toISOString(),
    validTo:new Date(start+2000).toISOString()});
  assert.deepEqual((await read('future')).result,[]);
  assert.equal((await read('future')).diagnostics.cache,true);
  t.mock.timers.tick(1000);
  assert.equal((await read('future')).result[0]?.id,a.id);
  assert.equal((await read('future')).diagnostics.cache,true);
  t.mock.timers.tick(1000);
  assert.deepEqual((await read('future')).result,[]);
});
test('Q14 old review, links and rank cache enforce deletion before return',async t=>{
  const {db,write,read,publish}=lab(t);
  const a=publish('keep','Retain the archive.');
  const b=publish('purge','Synthetic sensitive marker.');
  write({command:'link',type:'RELATED_TO',src:a.id,dst:b.id,reason:'coincident'});
  const host={snapshot:3};
  await read('marker',{},host);
  assert.equal((await read('marker',{},host)).diagnostics.cache,true);
  db.prepare('DELETE FROM knowledge WHERE id=?').run(b.knowledge_id);
  invalidateSearch(db);
  for (const command of ['show','links','search','recent','context','topics']) {
    const value=command==='links'?a.id:command==='search'?'marker':b.id;
    const data=await read(value,{command,history:true,explain:true},host);
    assert.doesNotMatch(JSON.stringify(data),/Synthetic sensitive marker/);
  }
  assert.equal((await read(a.id)).result[0].id,a.id);
});
test('S08 missing E5, skipped exact identifier, compound obligations and Basic isolation',async t=>{
  const {ctx,read,publish}=lab(t);
  ctx.mode='local';
  const a=publish('codec','Use encodePacket.');
  const b=publish('recovery','Check retryCount.');
  const skipped=await read('encodePacket');
  assert.equal(skipped.diagnostics.skipped,true);
  const combined=await read('encodePacket and retryCount',{limit:2});
  assert.deepEqual(new Set(combined.result.map(r=>r.id)),new Set([a.id,b.id]));
  assert.equal(combined.diagnostics.mode,'basic');
  assert.equal(combined.diagnostics.selection,'local');
  assert.match(combined.diagnostics.reason,/missing/);
  assert.equal(combined.incomplete,true);
  const brief=await read('encodePacket and retryCount',{limit:1,mode:'basic'});
  assert.equal(brief.missing.length,1);
  assert.equal(brief.withhold,true);
  assert.equal(ctx.mode,'local');
});
test('S10 a row limit must signal omitted protected constraints, including on a cache hit',async t=>{
  const {ctx,scope,read,publish,write}=lab(t);
  const rule=publish('rule','Require a signed receipt.',{retention:'PERMANENT'});
  const other=publish('limits','Use a bounded queue.');
  const options={command:'context',scope,limit:1};
  // The optional tail, including protected entries outside this scope, is not a gap.
  publish('hidden','Different platform.',{scope:{platform:'iOS'},retention:'PERMANENT'});
  const complete=await read('',options);
  assert.deepEqual(complete.result.map(v=>v.id),[rule.id]);
  assert.equal(complete.withhold,false);
  ctx.userApproved=true;
  write({command:'protect',knowledgeId:other.knowledge_id,pin:true});
  for (const repeat of [false,true]) {
    const clipped=await read('',options);
    if(repeat) assert.equal(clipped.diagnostics.cache,true);
    assert.deepEqual(clipped.result.map(v=>v.id),[other.id]);
    assert.equal(clipped.incomplete,true);
    assert.equal(clipped.withhold,true);
    assert.equal(clipped.diagnostics.reason,'REQUIRED_RESULT_LIMIT');
  }
  const both=await read('',{...options,limit:2});
  assert.deepEqual(both.result.map(v=>v.id),[other.id,rule.id]);
  assert.equal(both.withhold,false);
  for(let i=0;i<7;i++) publish('guard '+i,'Guard '+i,{retention:'PERMANENT'});
  const defaults=await read('',{command:'context',scope,detail:'ids'});
  assert.equal(defaults.result.length,8);
  assert.equal(defaults.incomplete,true);
  assert.equal(defaults.withhold,true);
});
test('S10 an omitted pin is checked as of the requested snapshot',async t=>{
  const {ctx,read,publish,write}=lab(t);
  const old=publish('rule','Require a signed receipt.');
  const latest=publish('notice','Read this notice.');
  ctx.userApproved=true;
  const pin=value=>write({command:'protect',knowledgeId:old.knowledge_id,pin:value});
  const page={command:'recent',limit:1};
  pin(true);
  const before=await read('',page,{snapshot:2});
  assert.deepEqual(before.result.map(v=>v.id),[latest.id]);
  assert.equal(before.withhold,false);
  pin(false);
  const protectedPage=await read('',{...page,knownAt:3});
  assert.deepEqual(protectedPage.result.map(v=>v.id),[latest.id]);
  assert.equal(protectedPage.withhold,true);
  assert.equal((await read('',page)).withhold,false);
});
test('S10 required matches below the result limit include exact hits, missing evidence and disputes',async t=>{
  const {read,publish}=lab(t);
  publish('deadline','Check the transport deadline.');
  publish('deadline','Check the service deadline.');
  const exact=await read('deadline',{limit:1});
  assert.equal(exact.result.length,1);
  assert.equal(exact.withhold,true);
  publish('candidate','An unverified constraint.',{evidence:[]});
  const latest=publish('notice','Read this notice.');
  for(const candidates of [false,true]){
    const packet=await read('',{command:'context',limit:1,candidates});
    assert.deepEqual(packet.result.map(v=>v.id),[latest.id]);
    assert.equal(packet.withhold,candidates);
  }
  const first=publish('toggle','Enable retries.');
  publish('toggle','Disable retries.',{expectedVersion:first.id,relation:'CONTRADICTS',reason:'conflicting tests'});
  const clean=publish('unrelated','A later observation.');
  const packet=await read('',{command:'context',limit:1});
  assert.deepEqual(packet.result.map(v=>v.id),[clean.id]);
  assert.equal(packet.incomplete,true);
  assert.equal(packet.withhold,true);
});
test('S10 charge packed responses per agent and task across sessions, dedupe only a transport retry',async t=>{
  const {ctx,db,read,publish}=lab(t);
  const item=publish('limits','Use a bounded queue.');
  ctx.profiles={context:'Custom',customContext:{tokens:1024,agent:1024,task:2048}};
  const one=await read(item.id,{}, {requestId:'retry'});
  const spent=()=>db.prepare('SELECT sum(spent) n FROM search_budgets').get().n;
  const before=spent();
  assert.ok(before>0);
  await read(item.id,{}, {requestId:'retry'});
  assert.equal(spent(),before);
  const two=await read(item.id,{}, {requestId:'new'});
  assert.equal(two.withhold,true);
  const child=await read(item.id,{}, {agent:'child',session:'b'});
  assert.equal(child.result.length,1);
  assert.ok(spent()<=2*2048);
  assert.ok(one.budget.charged>=Buffer.byteLength(JSON.stringify(one)));
  const tiny=await read(item.id,{tokens:128}, {agent:'another'});
  assert.equal(tiny.incomplete,true);
  assert.equal(tiny.result.length,0);
});
test('S10 Custom bounds, named profiles, no implicit coupling',()=>{
  for (const [group,fields] of Object.entries(profileLimits)) {
    const key='custom'+group[0].toUpperCase()+group.slice(1);
    for(const [field,[min,max]] of Object.entries(fields)) {
      for (const bad of [min-1,max+1,NaN,Infinity,null,'1']) {
        assert.throws(()=>profiles({[group]:'Custom',[key]:{...profiles()[key],[field]:bad}}));
      }
    }
  }
  assert.equal(profiles({resources:'Eco'}).context,'Balanced');
  assert.equal(profiles({context:'Extended'}).maintenance,'Balanced');
  assert.throws(()=>profiles({context:'Custom',customContext:{tokens:1024,agent:512,task:2048}}));
});
test('S09 frozen review cannot launch Graphify; unavailable graph preserves standalone search',async t=>{
  const {ctx,read,publish}=lab(t);
  const item=publish('protocol','Received event.');
  assert.equal((await updateGraph({...ctx,role:'reviewer'})).status,'frozen');
  const response=await read('protocol',{symbol:'readFrame'});
  assert.equal(response.diagnostics.graph,'unavailable');
  assert.equal(response.result[0].id,item.id);
});

const real = {skip:!process.env.ORCA_TEST_E5_HOME && 'Set ORCA_TEST_E5_HOME to an isolated verified model/runtime copy'};
test('S06 S08 real E5 CPU: two sessions, ten agents, queue pressure, cancellation, idle shutdown',real,async t=>{
  const {db,ctx,publish,read}=lab(t,'local');
  publish('colour','Red is the warning colour.');
  publish('transport','Use a bicycle for short trips.');
  publish('account','The recovery email is required for password resets.');
  // A loaded peer may finish before the other session has even started.
  // Reserve the short idle window for the explicit unload phase below.
  const limits={...profiles().customResources,idleMs:5000,queue:16};
  ctx.profiles={resources:'Custom',customResources:limits,context:'Extended'};
  const d=await reindex(db,ctx,{all:true});
  assert.equal(d.mode,'local',d.reason);
  assert.equal(d.vectors,3);
  assert.equal((await reindex(db,ctx,{all:true})).encoded,0);
  assert.equal(db.prepare('SELECT min(length(vector)) n FROM search_vectors').get().n,384*4);
  const prompts=['recovering the password','городской велосипед','warm hue','warning message','reset my login']; // ru-fixture
  const serial=[];
  for(const prompt of prompts) {
    const row=await read(prompt,{detail:'ids'},{agent:'control'});
    assert.equal(row.diagnostics.mode,'local',row.diagnostics.reason);
    serial.push(row.result.map(v=>v.id));
  }
  invalidateSearch(db);
  const jobs=Array.from({length:10},(_,i)=>read(prompts[i%5],{detail:'ids'},{session:i<5?'a':'b',agent:'worker-'+i}));
  const controller=new AbortController();
  const aborted=read('queued cancellation',{}, {session:'b',signal:controller.signal});
  controller.abort();
  await assert.rejects(aborted,/cancelled/);
  const rows=await Promise.all(jobs);
  for(const [i,row] of rows.entries()) {
    assert.equal(row.diagnostics.mode,'local',row.diagnostics.reason);
    assert.deepEqual(row.result.map(v=>v.id),serial[i%5]);
    assert.equal(row.diagnostics.session.loads,1);
    assert.ok(row.diagnostics.maxE5Tokens<=512);
  }
  const a=encoder(ctx),b=encoder({...ctx,session:'b'});
  const pids=[a.child.pid,b.child.pid];
  assert.notEqual(pids[0],pids[1]);
  await closeSearch(ctx);
  assert.equal(a.child,null);
  assert.equal((await read('mobile account',{}, {session:'b'})).diagnostics.mode,'local');
  const burst=await Promise.all(Array.from({length:8},(_,i)=>read('Burst pressure '+i,{},{
    session:'b',profiles:{resources:'Custom',customResources:{...limits,queue:1,idleMs:500}}})));
  assert.ok(burst.some(row=>row.diagnostics.reason==='E5 queue full' && row.diagnostics.mode==='basic'));
  assert.ok(burst.some(row=>row.diagnostics.mode==='local'));
  for(let n=0;n<40 && b.child;n++) await delay(50);
  assert.equal(b.child,null);
  for (const pid of pids) assert.throws(()=>process.kill(pid,0),e=>e.code==='ESRCH');
  t.diagnostic(JSON.stringify({agents:rows.length,matched:rows.length,sessions:[a.counters,b.counters],
    overflow:burst.filter(row=>row.diagnostics.mode==='basic').length,remainingWorkers:0,maxTokens:d.maxE5Tokens}));
});
test('S07 real delayed vectors rejected after deletion, replacement and generation change',real,async t=>{
  const {db,ctx,publish}=lab(t,'local');
  const a=publish('withdraw','Subject to removal.');
  const delayed=reindex(db,ctx,{all:true});
  db.prepare('DELETE FROM knowledge WHERE id=?').run(a.knowledge_id);
  db.exec('UPDATE meta SET event=event+1');
  invalidateSearch(db);
  assert.equal((await delayed).reason,'STALE_SNAPSHOT');
  const b=publish('replace','Initial decision.');
  const old=reindex(db,ctx,{all:true});
  publish('replace','Updated decision.',{relation:'SUPERSEDES',reason:'new test',expectedVersion:b.id,
    validFrom:new Date(Date.now()+1).toISOString()});
  assert.equal((await old).reason,'STALE_SNAPSHOT');
  const stale=reindex(db,ctx,{all:true});
  db.exec('UPDATE meta SET generation=generation+1');
  await assert.rejects(stale,/STALE_GENERATION/);
  assert.equal(db.prepare('SELECT count(*) n FROM search_vectors').get().n,0);
});
test('S08 real E5: engine crash and bounded restart stay separate from an exact skip',real,async t=>{
  const {db,ctx,publish,read}=lab(t,'local');
  publish('api','readMessage requires a session.');
  const d=await reindex(db,ctx,{all:true});
  assert.equal(d.mode,'local',d.reason);
  const first=await read('readMessage');
  assert.equal(first.diagnostics.skipped,true);
  const queue=encoder(ctx);
  const pending=read('what does the reader need?');
  queue.child.kill('SIGKILL');
  const fallback=await pending;
  assert.equal(fallback.diagnostics.mode,'basic');
  assert.equal(fallback.incomplete,true);
  const recovery=await read('what does the reader need?');
  assert.equal(recovery.diagnostics.mode,'local',recovery.diagnostics.reason);
  assert.equal(queue.counters.loads,2);
  process.env.ORCA_MODEL_HOME=join(ctx.root,'missing');
  const unavailable=await read('what does the reader need?');
  assert.equal(unavailable.diagnostics.mode,'basic');
  assert.match(unavailable.diagnostics.reason,/missing/);
  assert.equal(modelProfile().dimensions,384);
});
test('S10 a clipped optional match cannot evict a complete exact hit or hide a missing obligation',async t=>{
  const {publish,read}=lab(t);
  const a=publish('timeout','Apply transactionTimeout.');
  publish('packet','When the transaction fails '+'keep trying '.repeat(60));
  const packet=await read('transactionTimeout',{detail:'overview',tokens:800});
  assert.equal(packet.result[0].id,a.id);
  assert.equal(packet.incomplete,true);
  assert.equal(packet.withhold,false);
  const missing=await read('transactionTimeout',{conditions:['transactionTimeout','unavailableRule'],detail:'overview',tokens:800});
  assert.equal(missing.withhold,true);
  assert.deepEqual(missing.missing,[1]);
  assert.ok(Buffer.byteLength(JSON.stringify({...missing,status:'CURRENT',generation:1,protocol:1,queueMs:123.456}))<=800);
});
test('S09 real Graphify: separate dirty worktrees, coalescing, concurrent writes and graph failure',
  {skip:(!process.env.ORCA_TEST_GRAPHIFY || process.platform==='win32') && 'Set ORCA_TEST_GRAPHIFY to the real CLI path on POSIX'},async t=>{
  const {execFileSync}=await import('node:child_process');
  const {request}=await import('../skills/orca-pod/scripts/store/client.mjs');
  const home=fs.mkdtempSync(join(tmpdir(),'pod-graph-'));
  const main=join(home,'main'), feature=join(home,'feature'), bin=join(home,'bin');
  const env={HOME:home,USERPROFILE:home,ORCA_MODEL_HOME:join(home,'no-model'),PATH:bin+':'+process.env.PATH};
  const old=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
  const host={session:'graph-test'};
  const release=()=>fs.writeFileSync(join(home,'release'),'');
  t.after(async()=>{
    release();
    await request(main,{command:'close'},host).catch(()=>{});
    await delay(100);
    for(const [key,value] of Object.entries(old)) {
      if(value===undefined) delete process.env[key];
      else process.env[key]=value;
    }
    fs.rmSync(home,{recursive:true,force:true});
  });
  Object.assign(process.env,env);
  for(const path of [main,bin]) fs.mkdirSync(path);
  const git=(...args)=>execFileSync('git',['-C',main,...args],{stdio:'pipe'});
  git('init','-b','main');
  fs.writeFileSync(join(main,'index.js'),"import { normalizeKey } from './keys.js';\nexport function routeFrame(key) { return normalizeKey(key) + 1; }\n");
  fs.writeFileSync(join(main,'keys.js'),'export function normalizeKey(key) { return Math.abs(key); }\n');
  git('add','index.js','keys.js');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','seed');
  git('worktree','add','-b','feature',feature,'HEAD');
  for(const [root,n] of [[main,1],[feature,2]]) fs.appendFileSync(join(root,'index.js'),'export const margin = '+n+';\n');
  // Delay the real CLI outside SQLite. Markers live outside both working trees.
  fs.writeFileSync(join(bin,'graphify'),`#!/bin/sh
if [ "$1" = update ]; then
  [ -e "$HOME/fail" ] && exit 7
  if [ -e "$HOME/gate" ]; then
    echo "$PWD" >> "$HOME/in-flight"
    n=0
    while [ ! -e "$HOME/release" ] && [ "$n" -lt 600 ]; do sleep 0.05; n=$((n+1)); done
    [ -e "$HOME/release" ] || exit 8
  fi
fi
exec "$ORCA_TEST_GRAPHIFY" "$@"
`,{mode:0o700});
  const q=(root,command,data={})=>request(root,{command,...data},host);
  await q(main,'init');
  const a=await q(main,'publish',{operationId:'a',scope:{platform:'all'},subject:'transport',text:'Write the header first.',
    evidence:[{path:'index.js',method:'observed'}]});
  const {graph}=await q(main,'sync');
  assert.equal(graph.status,'updated',JSON.stringify(graph));
  const lookup=()=>q(main,'search',{value:'unknown-alias',symbol:'routeFrame'});
  const fresh=await lookup();
  assert.equal(fresh.diagnostics.graph,'structural');
  assert.equal(fresh.result[0]?.id,a.id);
  const nav=()=>q(main,'search',{detail:'adaptive',value:'unknown-alias',symbol:'routeFrame'});
  const path=await nav();
  assert.equal(path.result[0].source,'index.js');
  assert.equal(path.result[0].graph,true);
  assert.ok(path.result[0].revision);
  // A strongly matching neighbour must not displace the requested symbol
  // from the single optional card in related mode.
  const neighbour=await q(main,'publish',{operationId:'keys',scope:{platform:'all'},subject:'keys',
    text:'Normalize the transport key before sending.',evidence:[{path:'keys.js',method:'observed'}]});
  const related={value:'normalize the transport key before sending',symbol:'routeFrame',detail:'adaptive',work:'related'};
  const wider=await q(main,'search',{...related,work:'investigate'});
  assert.ok(wider.result.some(v=>v.id===neighbour.id && v.graph));
  assert.equal((await q(main,'search',related)).result[0].id,a.id);
  fs.writeFileSync(join(main,'extra.js'),'export const changed = true;\n');
  fs.writeFileSync(join(home,'gate'),'');
  const first=q(feature,'sync');
  for(let n=0;n<200 && !fs.existsSync(join(home,'in-flight'));n++) await delay(50);
  assert.ok(fs.existsSync(join(home,'in-flight')));
  const second=q(feature,'sync');
  const [stale,b]=await Promise.all([lookup(),q(main,'publish',{operationId:'b',scope:{platform:'all'},subject:'quota',
    text:'Limit retries.',evidence:[{source:'fixture',method:'tested'}]})]);
  assert.equal(stale.diagnostics.graph,'stale');
  assert.equal(stale.result.length,0);
  assert.equal((await nav()).diagnostics.graph,'stale');
  assert.equal((await q(main,'show',{id:b.id})).result[0].id,b.id);
  release();
  const updates=await Promise.all([first,second]);
  assert.ok(updates.every(u=>u.graph.status==='updated'),JSON.stringify(updates));
  assert.equal(fs.readFileSync(join(home,'in-flight'),'utf8').trim().split('\n').length,1);
  fs.writeFileSync(join(home,'fail'),'');
  const failed=await q(main,'sync');
  assert.equal(failed.graph.status,'unavailable');
  assert.equal((await q(main,'search',{value:'quota',symbol:'routeFrame'})).result[0].id,b.id);
  t.diagnostic(JSON.stringify({version:graph.version,fresh:'structural',dirty:'stale',worktrees:2,
    updates:1,requests:2,concurrentRead:true,concurrentWrite:true,failure:failed.graph.status,retained:true}));
});

test('S19 a current-state query distinguishes prose about a former limit without asserting a replacement',async t=>{
  const {publish,read}=lab(t);
  const former=publish('AudioPolicy','Earlier audio stream limit was ten minutes.');
  const current=publish('AudioPolicy','Audio playback now permits up to twenty minutes.');
  const {result}=await read('What is the current audio stream limit?',{detail:'verification'});
  assert.equal(result[0].id,current.id);
  assert.ok(result.some(v=>v.id===former.id && v.state==='ACTIVE'));
  const historical=await read('What was the earlier audio stream limit?');
  assert.equal(historical.result[0].id,former.id);
});

test('S19 tied lexical results use publication order independently of random IDs',async t=>{
  const {publish,read}=lab(t);
  const known=[];
  for(const name of ['mercury','venusxy','earthxy','jupiter','neptune','saturnx','uranusx','plutoxy'])
    known.push(publish(name,'An orbital catalogue entry for '+name).id);
  const result=await read('orbital catalogue',{limit:5,detail:'ids'});
  assert.deepEqual(result.result.map(row=>row.id),known.slice(0,5));
});

test('adaptive guard searches do not call E5 and do not lose an unrelated requirement',async t=>{
  const {publish,read,db,ctx}=lab(t,'local');
  publish('Style','A line about a typo in a name.');
  const q={detail:'adaptive',work:'precise'};
  const a=await read('Fix a typo',q);
  assert.equal(a.withhold,false);
  assert.equal(a.diagnostics.encoded,0);
  assert.equal(a.result.length,0);
  const rule=publish('Policy','Keep the legacy feature gate enabled.',{kind:'requirement'});
  const initial=await search(db,ctx,{command:'context',detail:'adaptive'});
  assert.deepEqual(initial.result.map(v=>v.id),[rule.id]);
  assert.equal(initial.diagnostics.encoded,0);
  const b=await read('Fix a typo',{...q,kind:'observation'});
  assert.equal(b.result[0].id,rule.id);
  assert.equal(b.result[0].text,'Keep the legacy feature gate enabled.');
  assert.equal(b.result[0].required,true);
  assert.equal(b.withhold,false);
  assert.equal(b.diagnostics.route,'guards');
  assert.equal(db.prepare('SELECT count(*) n FROM search_vectors').get().n,0);
  const short=await read('Fix a typo',{...q,tokens:180});
  assert.ok(short.incomplete&&short.withhold);
  await assert.rejects(read('test',{...q,work:'other'}),/Invalid adaptive/);
});

test('adaptive handoffs preserve a frozen cut, scope, coverage, flags and protected tails',async t=>{
  const {read,publish,write,ctx}=lab(t);
  const x=publish('Protected','The old policy remains.',{retention:'PERMANENT'});
  const y=publish('Extra','A second protected policy.');
  ctx.userApproved=true;
  write({command:'protect',knowledgeId:y.knowledge_id,pin:true});
  publish('Hidden','Outside this scope.',{kind:'requirement',scope:{platform:'iOS'}});
  const q={detail:'adaptive',scope:{platform:'Android'},work:'precise'};
  const a=await read('Update label',{...q,limit:1});
  assert.ok(a.withhold&&a.incomplete);
  const b=await read('Update label',q,{snapshot:x.event??1,role:'reviewer'});
  assert.deepEqual(b.result.map(v=>v.id),[x.id]);
  assert.ok(!b.result[0].receipt);
  const c=await read('Update label',{...q,conditions:['notfound']});
  assert.ok(c.withhold);
  assert.deepEqual(c.missing,[0]);
  const z=publish('A disputed subject','First side.');
  publish('A disputed subject','Opposite side.',{relation:'CONTRADICTS',expectedVersion:z.id,reason:'Conflict'});
  const d=await read('Update label',q);
  assert.ok(d.result.some(v=>v.id===y.id));
  assert.ok(d.withhold && d.disputes.length);
});

test('adaptive roles select an exact fragment and keep independent evidence available',async t=>{
  const {read,publish}=lab(t);
  const text='Other notes are unrelated.\nClient refresh policy = rotate on use.\nArchive conditions apply elsewhere.';
  const v=publish('Client guide',text);
  publish('Adapter','A client refresh adapter.',{kind:'decision'});
  const q={detail:'adaptive',work:'related'};
  const x=await read('client refresh policy',q,{role:'implementer'});
  const a=x.result.find(i=>i.id===v.id);
  assert.equal(a.text,'Client refresh policy = rotate on use.');
  assert.equal(text.slice(a.span[0],a.span[1]),a.text);
  assert.equal(a.source,'Client guide');
  assert.ok(a.receipt);
  assert.ok(!x.withhold);
  const chief=await read('client refresh policy',q,{role:'chief',snapshot:2});
  assert.equal(chief.result.length,1);
  assert.ok(chief.result[0].source);
  const exact=await read(v.id,{...q,work:'precise'});
  assert.equal(exact.result[0].text,text);
  const repeated=await read('client refresh policy',q,{role:'implementer'});
  assert.notEqual(a.receipt,repeated.result.find(i=>i.id===v.id).receipt);
  assert.equal(repeated.diagnostics.cache,true);
  const prev=await read('client refresh policy',{detail:'overview'});
  assert.ok(prev.result.some(i=>i.text===text));
});


test('adaptive safety overrides routing and retains uncertainty, negations and history',async t=>{
  const {read,publish}=lab(t);
  const caution='Access is allowed.\nNever allow access without the original key.';
  const v=publish('Access',caution);
  const q={detail:'adaptive',work:'precise'};
  for(const [text,work] of [['investigate access failure','investigate'],['access refactor','design'],['access regression','history']]) {
    const a=await read(text,q);
    assert.equal(a.diagnostics.work,work);
    assert.equal(a.result[0].text,caution);
  }
  assert.equal((await read('Fix a typo',{detail:'adaptive'})).diagnostics.route,'guards');
  const previous=await read('access',{...q,knownAt:1,independent:true});
  assert.equal(previous.result[0].id,v.id);
  assert.ok(!previous.result[0].receipt);
  const stale=await read('Fix a typo',q,{role:'planner',stale:new Set([v.id]),unavailable:new Set()});
  assert.ok(stale.withhold && stale.result[0].flags.includes('NEEDS_REVIEW'));
  const protectedNote=publish('Review rule','Read the original and the test.',{kind:'constraint'});
  assert.equal((await read('foo',q)).result[0].id,protectedNote.id);
});

test('adaptive anchor checks actual scoped source lines, version, ambiguity and frozen views',async t=>{
  const {ctx,publish,read}=lab(t);
  const line='return cache.read(request);';
  const save=(path,text)=>fs.writeFileSync(join(ctx.root,path),text);
  const add=(path,text,extra={})=>publish(path,text,{evidence:[{type:'file',method:'observed',path}],...extra});
  save('near.js','cache.read(request);\n');
  save('real.js','function get() {\n  '+line+'\n}\n');
  save('foreign.js',line);
  add('near.js','Cache service read request cache.');
  add('foreign.js','Cache request.',{scope:{platform:'iOS'}});
  const found=add('real.js','Cache guide.');
  const q={detail:'adaptive',work:'precise',anchor:line,scope:{platform:'Android'}};
  const get=host=>read('cache request',q,host);
  const a=await get();
  assert.equal(a.result[0].id,found.id);
  assert.equal(a.result[0].source,'real.js');
  assert.equal(a.result[0].line,2);
  assert.equal(a.diagnostics.anchor,'matched');
  assert.equal(a.diagnostics.work,'related');
  assert.equal((await get({snapshot:3,role:'reviewer'})).diagnostics.anchor,'frozen');
  save('other.js',line);
  add('other.js','Cache record.');
  const multiple=await get();
  assert.equal(multiple.diagnostics.anchor,'ambiguous');
  assert.ok(multiple.result.every(v=>v.line===undefined));
  save('real.js','// replaced\n'+line);
  assert.equal((await get()).diagnostics.anchor,'unverified');
  await assert.rejects(read('cache',{...q,anchor:'a\nb'}),/anchor/);
  const current=await read('cache',{...q,history:true});
  assert.equal(current.diagnostics.anchor,'frozen');
});
