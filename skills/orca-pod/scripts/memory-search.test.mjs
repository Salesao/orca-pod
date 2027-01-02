import {legacySelection} from '../../../test/fixtures/legacy-selection.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync,spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {buildIndex,collectCorpus,readIndex} from './memory-index.mjs';
import {searchRanked,rrf} from './memory-rank.mjs';
import {chunkSource,tokens} from './memory-chunks.mjs';
import {walk,replacements} from './memory-knowledge.mjs';
import {checkVector,compatibleVectors} from './memory-vectors.mjs';
import {acquireMemoryLock} from './memory-files.mjs';

const script=base=>fileURLToPath(new URL(['init','sync'].includes(base)?'../../../test/fixtures/legacy-memory.mjs':'./memory-'+base+'.mjs',import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const now='2026-01-03T00:00:00.000Z';
const source=(path,text,extra={})=>({id:'file:'+path,path,text,kind:'spec',title:'Example',tags:[],summary:'',
  date:now,verification:'unknown',outcome:'unknown',supersedes:[],fingerprint:sha(text),...extra});
function record(id, value, supersedes=[], tags=['timeouts','android','v3'], extra={}) {
  const title='Gateway configuration', summary='Policy limits';
  const fact={kind:'fact',basis:'observed',text:value,sources:[{kind:'file',path:'docs/example.md',note:'test result'}]};
  const data={taskId:id,title,summary,tags,items:[fact],supersedes};
  return source('records/'+id+'.json',JSON.stringify(data,null,2),{...data,id:'record:'+id,kind:'record',
    verification:'self-checked',outcome:'completed',...extra});
}
function fixture(t) {
  const cwd=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'pod search ')));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const opts={cwd,env:{...process.env,ORCA_MODEL_HOME:join(cwd,'.models')},encoding:'utf8'};
  function write(path,text) {
    fs.mkdirSync(dirname(join(cwd,path)),{recursive:true});
    fs.writeFileSync(join(cwd,path),text);
  }
  execFileSync(process.execPath,[script('init'),'--init'],opts);
  return {cwd,write,run:(cmd,...args)=>JSON.parse(execFileSync(process.execPath,[script(cmd),...args],opts)),
    status:(cmd,...args)=>spawnSync(process.execPath,[script(cmd),...args],opts)};
}

test('token forms keep Unicode, code boundaries and query terms independent',()=>{
  const text='ＡＰＩ buildHTTPServer ERR_408 lib/auth.go DB.connection x 7';
  const words=tokens(text);
  for (const word of ['api','buildhttpserver','http','server','err_408','408','lib/auth.go','auth.go','db.connection','connection','x','7']) assert.ok(words.includes(word),word);
  assert.ok(tokens('ПримерТеста').includes('теста')); // ru-fixture
  const idx=buildIndex([source('a',text),source('b','ERR_4081 buildHTTPServers HTTP 408')]);
  assert.equal(searchRanked(idx,'ERR_408')[0].id,'file:a');
  assert.equal(searchRanked(idx,'buildHTTPServer')[0].exact,1);
  assert.ok(searchRanked(idx,'auth.go absentWord').length);
  assert.deepEqual(searchRanked(idx,'   '),[]);
  assert.equal(rrf(null,1,60),1/61);
  assert.equal(rrf(2,1,60),1/62+1/61);
});

test('whitespace-heavy fragments are bounded and retain the original text',()=>{
  const text='item    '.repeat(112).trim();
  const chunks=chunkSource(source('dense',text));
  assert.ok(chunks.length>1);
  assert.ok(chunks[0].to<=340);
  assert.ok(chunks.every(c=>c.start===1 && c.end===1));
  assert.equal(chunks.map(c=>text.slice(c.from,c.to)).join(''),text);
});

test('one slot per source, inclusive line ranges, oversized code blocks and CRLF',()=>{
  const text=['# Example','## Intro','searchTerm','sample '.repeat(400),'## Method','### Cache','| Name | Value |','| --- | --- |',
    '| searchTerm | setRetryDelay |','```js','# not a section','X'.repeat(2200),'resetTimer','```','- option A','- option B'].join('\r\n');
  const a=source('a',text), b=source('b','searchTerm'), idx=buildIndex([a,b]);
  const hits=searchRanked(idx,'searchTerm setRetryDelay',2);
  assert.equal(new Set(hits.map(r=>r.id)).size,2);
  const c=hits[0].citation;
  assert.ok(c.start<=9 && c.end>=9);
  assert.deepEqual(c.section,['Example','Method','Cache']);
  assert.ok(hits[0].additional.length);
  for (const chunk of chunkSource(a)) {
    assert.ok(chunk.to-chunk.from<=920);
    assert.ok(!chunk.section.includes('not a section'));
    assert.equal(chunk.start,text.slice(0,chunk.from).split('\n').length);
  }
  const last=searchRanked(idx,'resetTimer')[0].citation;
  assert.match(last.quote,/resetTimer/);
  assert.equal(last.quote,text.slice(last.from,last.to));
});

test('branch ranks, vector-only hits and absence from the second branch',()=>{
  const index=buildIndex([source('a','first'),source('b','second')]);
  const hits=searchRanked(index,'unrelated',2,{stage:'G',cosines:[0.1,0.8],explain:true});
  assert.equal(hits[0].id,'file:b');
  assert.equal(hits[0].ranks.lexical,null);
  assert.equal(hits[0].ranks.vector,1);
  assert.equal(searchRanked(index,'first',1,{explain:true})[0].ranks.vector,null);
  for (const bad of [[NaN],[0],[1,1]]) assert.throws(()=>checkVector(Float32Array.from(bad),1));
  assert.equal(compatibleVectors({...index,vectors:{space:'other',dimensions:1,hashes:['a','b']}},{space:'x',dimensions:1}),false);
});

test('current vs history, forks, cycles, unverified supersession, links and dangling nodes',()=>{
  const a=record('a','timeout = 5s'), b=record('b','timeout = 8s',['a']), c=record('c','timeout = 9s',['b']);
  const idx=buildIndex([a,b,c,source('docs/example.md','[note](details.md)'),source('docs/details.md','[back](example.md)')]);
  assert.deepEqual(replacements(idx.graph,a.id).ids,[b.id,c.id]);
  assert.equal(searchRanked(idx,'timeout')[0].id,c.id);
  assert.ok([a.id,b.id].includes(searchRanked(idx,'timeout',1,{history:true})[0].id));
  const cite=searchRanked(idx,'timeout')[0].citation;
  assert.equal(cite.field,'items[0].text');
  assert.equal(JSON.parse(cite.quote),'timeout = 9s');
  assert.equal(walk(idx.graph,c.id).find(r=>r.id==='file:docs/details.md').path.length,2);
  assert.equal(idx.conflicts.length,0);
  const branch=buildIndex([a,b,record('x','timeout = 6s',['a']),record('z','timeout = 3s',['missing'])]);
  assert.equal(replacements(branch.graph,a.id).ids.length,2);
  assert.ok(branch.graph['record:z'].some(e=>e.to===null));
  const cycle=buildIndex([record('a','timeout = 5s',['b']),b]);
  assert.ok(replacements(cycle.graph,a.id).cycle);
  assert.ok(searchRanked(cycle,'timeout').every(r=>r.decision.uncertain));
  const partial=buildIndex([a,record('partial','timeout = 9s',['a'],[],{outcome:'blocked'})]);
  assert.equal(searchRanked(partial,'timeout')[0].id,a.id);
});

test('summary evidence keeps all origins and verification, scalar conflicts are scoped',()=>{
  const a=record('a','timeout = 5s'), b=record('b','timeout = 5s');
  const idx=buildIndex([a,b,record('c','timeout = 6s'),record('d','timeout = 8s',[],['timeouts','ios','v3']),
    record('e','timeout = 4s',[],['timeouts','android','v2']),record('f','timeout = 3s',[],[],{verification:'not-checked'})]);
  const evidence=idx.topics[0].facts[0].evidence;
  assert.deepEqual(evidence.map(x=>x.id),[a.id,b.id]);
  assert.ok(evidence.every(e=>e.verification==='self-checked' && e.trust==='self'));
  assert.equal(idx.conflicts.length,2);
  for (const issue of idx.conflicts) assert.equal(issue.right.id,'record:c');
  assert.equal(buildIndex([a,record('x','timeout = 5000ms')]).conflicts.length,0);
});

test('a long record stores its title, tags and summary frequencies once',()=>{
  const first=record('one','timeout = 5s',[],['backend','android','v2']);
  const obj=JSON.parse(first.text);
  obj.summary='UniqueSummaryMarker';
  obj.items=Array.from({length:15},(_,i)=>({...obj.items[0],text:'item number '+i}));
  const text=JSON.stringify(obj,null,2);
  const idx=buildIndex([{...first,text,summary:obj.summary,fingerprint:sha(text)}]);
  // Once in source metadata and once as an indexed summary field.
  assert.equal(JSON.stringify(idx).split('"uniquesummarymarker"').length-1,2);
  assert.equal(searchRanked(idx,'UniqueSummaryMarker')[0].citation.field,'summary');
  assert.equal(searchRanked(idx,'android')[0].id,'record:one');
});

test('a shared project tag separates subjects while platforms and versions stay in scope',()=>{
  const idx=buildIndex([
    record('a','timeout = 5s',[],['suite','payments','android','v2']),
    record('b','timeout = 7s',[],['suite','payments','android','v2']),
    record('c','timeout = 8s',[],['suite','payments','ios','v3']),
    record('d','timeout = 4s',[],['suite','uploads','android','v2']),
    record('e','timeout = 5s',[],['suite','payments','android','v2']),
    record('f','timeout = 6s',[],['network','android','v1']),
    record('g','timeout = 6s',[],['network','ios','v1'])
  ]);
  assert.deepEqual(idx.topics.map(t=>t.topic),['suite / payments','suite / uploads','network']);
  assert.deepEqual(idx.topics[0].facts[0].evidence.map(e=>e.id),['record:a','record:e']);
  assert.equal(idx.conflicts.length,2);
  assert.ok(idx.conflicts.every(c=>c.topic==='suite / payments' && c.scope==='android'));
});

test('only writer rebuilds, lock contention, stale excerpts, no symlinks, interrupted publication',t=>{
  const {cwd,write,run,status}=fixture(t);
  const dir='.orca-pod/memory/.index', path=dir+'/index.json', doc='docs/superpowers/specs/demo.md';
  write(doc,'# demo\n\ncallSocketTimer');
  run('sync','--index-only');
  const saved=fs.readFileSync(join(cwd,path));
  assert.equal(run('sync','--index-only').index,'unchanged');
  write(doc,'# demo\n\ncurrentSocket');
  const stale=run('query','search','callSocketTimer','--mode','basic');
  assert.equal(stale.status,'STALE');
  assert.ok(stale.result[0].citation.stale);
  const lock=acquireMemoryLock(cwd);
  try { assert.equal(status('sync','--index-only').status,1); }
  finally {lock.release();}
  assert.deepEqual(fs.readFileSync(join(cwd,path)),saved);
  write(dir+'/.orca-memory-abcd.tmp','interrupted');
  fs.symlinkSync(join(cwd,doc),join(cwd,doc+'.md'));
  run('sync','--index-only');
  assert.ok(!fs.existsSync(join(cwd,dir+'/.orca-memory-abcd.tmp')));
  assert.equal(collectCorpus(cwd).filter(s=>s.kind==='spec').length,1);
  assert.equal(run('query','search','file:'+doc).diagnostics.mode,'direct');
  assert.equal(run('query','search','something','--mode','local').diagnostics.mode,'basic');
  assert.equal(status('query','search','bad','--limit','50').status,2);
  fs.renameSync(join(cwd,doc),join(cwd,doc+'.renamed.md'));
  assert.equal(status('query','show','file:'+doc).status,1);
  write(path,'{"schemaVersion":999}');
  assert.throws(()=>readIndex(cwd));
  assert.equal(run('sync','--index-only').index,'updated');
  assert.equal(run('query','status').result.schemaVersion,2);
});

test('writer rejects invalid UTF-8 before commit and repairs missing or malformed derived data',t=>{
  const {cwd,write,run,status}=fixture(t);
  const dir=join(cwd,'.orca-pod/memory/.index');
  const snapshot=join(dir,'index.json');
  fs.rmdirSync(dir);
  assert.equal(run('sync','--index-only').index,'updated');
  const invalid=readIndex(cwd);
  invalid.sources[0].chunks[0].terms=[null];
  fs.writeFileSync(snapshot,JSON.stringify(invalid));
  assert.throws(()=>readIndex(cwd));
  assert.equal(run('sync','--index-only').index,'updated');
  const before=fs.readFileSync(snapshot);
  write('docs/superpowers/bad.md',Buffer.from([65,255,255,10]));
  assert.equal(status('sync','--index-only').status,1);
  assert.deepEqual(fs.readFileSync(snapshot),before);
});

test('metadata corruption cannot promote a source or break topic lookups silently',t=>{
  const {cwd,run}=fixture(t);
  const snapshot=join(cwd,'.orca-pod/memory/.index/index.json');
  run('sync','--index-only');
  for (const corrupt of [
    idx=>{idx.sources[0].verification='reviewed';},
    idx=>{idx.topics=[null];},
    idx=>{idx.graph[idx.sources[0].id]=[null];}
  ]) {
    const invalid=readIndex(cwd);
    corrupt(invalid);
    fs.writeFileSync(snapshot,JSON.stringify(invalid));
    assert.throws(()=>readIndex(cwd),/Incompatible search index/);
    assert.equal(run('sync','--index-only').index,'updated');
    assert.equal(readIndex(cwd).sources[0].verification,'unknown');
  }
  legacySelection(cwd,join(cwd,'.models'),{mode:'local',id:'e5-small',device:'cpu'});
  const status=run('query','status').result;
  assert.equal(status.compatible,false);
  assert.notEqual(status.selectedSpace,status.profileSpace);
  assert.match(status.reason,/incompatible vector index/);
});

test('outgoing report path survives a backlink and competing member name matches',()=>{
  const docs=Array.from({length:10},(_,i)=>source('d'+i+'.md','checkpoint'+i+'Guard'));
  docs[0]=source('d0.md','checkpoint0Guard [report](bridge.md)');
  const idx=buildIndex([...docs,source('bridge.md','[result](proof.md)',{kind:'report'}),
    source('proof.md','[see](bridge.md)',{kind:'report'})]);
  const hits=searchRanked(idx,'checkpoint0Guard',5);
  assert.equal(hits[0].id,'file:d0.md');
  assert.equal(hits.find(h=>h.id==='file:proof.md').via.length,2);
});

test('full IDs read only the requested current source and reject paths outside the corpus',t=>{
  const {cwd,write,run}=fixture(t);
  const doc='docs/superpowers/specs/lookup.md';
  write(doc,'# demo\n\ncallSocketTimer');
  run('sync','--index-only');
  write(doc,'# New content');
  write('docs/superpowers/unrelated.md',Buffer.from([255]));
  const hit=run('query','search','file:'+doc);
  assert.equal(hit.status,'STALE');
  assert.equal(hit.freshnessScope,'file:'+doc);
  assert.equal(hit.result[0].excerpt,'# New content');
  const preview=run('query','show','file:'+doc);
  assert.equal(preview.status,'STALE');
  assert.equal(preview.freshness.scope,'source');
  assert.equal(preview.result.text,'# New content');
  assert.equal(preview.result.changed,true);
  fs.unlinkSync(join(cwd,'docs/superpowers/unrelated.md'));
  write('private.md','sensitive');
  for(const name of ['private.md','docs/superpowers/../../private.md','.orca-pod/memory/.index/debug.md']) {
    assert.notEqual(run('query','search','file:'+name).diagnostics.mode,'direct');
  }
});

test('only the lock owner can reclaim interrupted record staging files',t=>{
  const {cwd,write,run,status}=fixture(t);
  const rec='.orca-pod/memory/records/';
  const prior=rec+'alreadySaved.json';
  const record={
    schemaVersion:1,recordedAt:now,mode:'standalone',outcome:'completed',verification:'self-checked',
    taskId:'alreadySaved',title:'Saved document',summary:'Confirmed in code',
    tags:['test'],supersedes:[],items:[{kind:'fact',basis:'observed',text:'Value = 15',
      sources:[{kind:'file',path:'docs/source.md',note:'Checked file'}]}]
  };
  write('docs/source.md','Value = 15');
  const bytes=JSON.stringify(record);
  write(prior,bytes);
  run('sync','--index-only');
  const partial=rec+'.orca-memory-123-0123456789abcdef.tmp';
  const linked=rec+'.orca-memory-124-0123456789abcdef.tmp';
  write(partial,'{');
  fs.linkSync(join(cwd,prior),join(cwd,linked));
  const lock=acquireMemoryLock(cwd);
  try {
    assert.equal(status('sync','--index-only').status,1);
    assert.equal(run('query','show','record:alreadySaved').result.text,bytes);
    assert.ok(fs.existsSync(join(cwd,partial)));
    assert.ok(fs.existsSync(join(cwd,linked)));
  } finally {lock.release();}
  assert.equal(run('sync','--index-only').index,'unchanged');
  assert.equal(fs.readFileSync(join(cwd,prior),'utf8'),bytes);
  assert.deepEqual(fs.readdirSync(join(cwd,rec)),['alreadySaved.json']);
  write(rec+'.orca-memory-user.tmp','unrelated');
  assert.equal(status('sync','--index-only').status,1);
  assert.equal(fs.readFileSync(join(cwd,rec+'.orca-memory-user.tmp'),'utf8'),'unrelated');
});

test('status detects a missing or truncated matrix before model startup',async t=>{
  const {cwd,write,run}=fixture(t);
  const {inputs,queryCosines}=await import('./memory-vectors.mjs');
  const {modelProfile}=await import('./memory-model.mjs');
  run('sync','--index-only');
  legacySelection(cwd,join(cwd,'.models'),{mode:'local',id:'e5-small',device:'cpu'});
  const profile=modelProfile();
  const setting={mode:'local',id:profile.id,device:'cpu'};
  const idx=readIndex(cwd);
  const hashes=Array.from(inputs(idx),sha);
  const vectors={hashes,digest:'a'.repeat(64),dimensions:profile.dimensions,
    space:run('query','status').result.selectedSpace};
  const snapshot={vectors,vectorDigest:sha(JSON.stringify(vectors)),...idx};
  write('.orca-pod/memory/.index/index.json',JSON.stringify(snapshot));
  assert.equal(compatibleVectors(snapshot,profile),true);
  assert.equal(run('query','status').result.compatible,false);
  write('.orca-pod/memory/.index/'+vectors.digest+'.f32','partial');
  assert.match(run('query','status').result.reason,/Incomplete vector file/);
  await assert.rejects(queryCosines(cwd,snapshot,setting,'why'),/Incomplete vector file/);
});

test('reject invalid UTF-8 before writing a record and distinguish nested evidence dates',t=>{
  const cwd=fs.mkdtempSync(join(tmpdir(),'pod record '));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const env={...process.env,HOME:cwd,USERPROFILE:cwd};
  fs.mkdirSync(join(cwd,'docs'));
  fs.writeFileSync(join(cwd,'docs/example.md'),'test');
  const cli=name=>fileURLToPath(new URL('./memory-'+name+'.mjs',import.meta.url));
  execFileSync(process.execPath,[cli('init')],{cwd,env});
  const input={...JSON.parse(record('sample','timeout = 4s').text),
    schemaVersion:1,mode:'standalone',outcome:'completed',verification:'self-checked'};
  input.items[0].sources[0].recordedAt=now;
  const sync=bytes=>spawnSync(process.execPath,[cli('sync'),'--index-only','--record','-'],
    {cwd,encoding:'utf8',input:bytes,env});
  const invalid=Buffer.from(JSON.stringify(input));
  invalid[invalid.indexOf(input.summary)]=255;
  for (const bytes of [invalid,'{']) {
    const rejected=sync(bytes);
    assert.equal(rejected.status,1);
    assert.deepEqual(JSON.parse(rejected.stdout),
      {record:'failed',index:'not-run',graph:'not-requested',overall:'failure'});
    assert.equal(fs.existsSync(join(cwd,'.orca-pod/memory/records')),false);
  }
  assert.equal(JSON.parse(sync(JSON.stringify(input)).stdout).record,'created');
  assert.equal(JSON.parse(sync(JSON.stringify(input)).stdout).record,'unchanged');
  input.items[0].sources[0].recordedAt='2020-03-01T10:00:00.000Z';
  const conflict=sync(JSON.stringify(input));
  assert.equal(conflict.status,1);
  assert.equal(JSON.parse(conflict.stdout).record,'failed');
  assert.equal(JSON.parse(conflict.stdout).index,'not-run');
});
