// The answer key is opened only by the offline grader. No calls to the model.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {basename} from 'node:path';
import {createHash} from 'node:crypto';

assert.equal(basename(process.cwd()),'native-cycle');
const loadJSON=file=>JSON.parse(fs.readFileSync(new URL(file,import.meta.url)));
const read=file=>fs.readFileSync(file,'utf8').trim().split('\n').map(s=>JSON.parse(s));
const gold=JSON.parse(fs.readFileSync(basename(process.cwd())==='second'?'../oracle/answers.json':'oracle/answers.json')),tests=loadJSON('history.json');
const sums=new Map(),graded=[],costs=[],cases=[];
const digest=x=>createHash('sha256').update(x).digest('hex');
const profiles=fs.readdirSync('events').filter(f=>f.endsWith('.jsonl')).sort();
for(const file of [...profiles,...[1,2,3].map(n=>'control-'+n+'.jsonl')]){
  const control=file.startsWith('control-');
  const log=control?[]:read('events/'+file);
  if(!control)assert.equal(log.at(-1).op,'end',file);
  const responses=read('answers/'+file);
  const {engine,series}=responses[0],key=series+'/'+engine;
  if(!sums.has(key))sums.set(key,{engine,series,n:0,correct:0,supported:0,supportedCorrect:0,
    before:0,after:0,absent:0,refusals:0,stale:0,exposed:0,oldMention:0,
    inserted:0,changed:0,neighbor:0,calls:0,nativeCalls:0,converted:0,rejected:0,
    failures:0,blocked:0,writeIn:0,writeOut:0,answerIn:0,answerOut:0,setupMs:0,answerMs:0});
  const t=sums.get(key);
  for(const answer of responses){
    const {index,phase,story,question,usage,context}=answer;
    assert.equal(tests.find(x=>x.id===story).questions[index],question);
    if(!control){
      const row=log.find(x=>x.op==='retrieval'&&x.phase===phase&&x.index===index);
      assert.equal(answer.sha,digest(JSON.stringify(row)));
    }
    const expected=gold[story][phase][index],absent=expected==='UNKNOWN',actual=(answer.answer||'').trim();
    const correct=actual===expected;
    const former=!absent&&phase==='after'&&story!=='c'?gold[story].before[0]:null;
    const stale=!!former&&actual.includes(former);
    const exposed=!absent&&context.includes(expected);
    const oldMention=!!former&&context.includes(former);
    t.n++;t.correct+=+correct;t.stale+=+stale;t.exposed+=+exposed;t.oldMention+=+oldMention;
    if(absent){t.absent++;t.refusals+=+correct;}
    else{
      t.supported++;t.supportedCorrect+=+correct;
      t[phase]+=+correct;
    }
    t.answerIn+=usage.prompt_tokens;t.answerOut+=usage.completion_tokens;t.answerMs+=answer.elapsedMs;
    graded.push({engine,series,story,phase,index,actual,expected,correct,stale,exposed,oldMention,
      contextBytes:Buffer.byteLength(context),sourceBytes:answer.bytes});
  }
  if(control)continue;
  const {story}=log[0];
  const success=log.filter(x=>x.op==='write'&&x.success);
  const snapshots=log.filter(x=>x.op==='snapshot');
  function retained(stage,identifier){
    if(['Q','R'].includes(engine))return snapshots.find(x=>x.phase===stage)?.files.some(f=>f.text.includes(identifier))??false;
    return success.some(x=>x.phase===stage&&x.statement.includes(identifier));
  }
  const inserted=retained('insert',gold[story].before[0]);
  const changed=story!=='c'&&retained('update',gold[story].after[0]);
  const neighbor=story==='c'&&retained('update',gold[story].after[1]);
  t.inserted+=+inserted;t.changed+=+changed;t.neighbor+=+neighbor;
  t.setupMs+=log.at(-1).elapsedMs;
  for(const x of log){
    if(x.op==='response'){
      t.calls++;t.writeIn+=x.usage.prompt_tokens;t.writeOut+=x.usage.completion_tokens;
      t.nativeCalls+=x.output[0].message.tool_calls?.length||0;
      costs.push({engine,series,story,phase:x.phase,...x.usage});
    }
    if(x.op==='normalized-fence')t.converted++;
    if(x.op==='rejected-fence'||x.op==='invalid-call')t.rejected++;
    if(x.op==='blocked-request')t.blocked++;
    if(x.success===false||x.op==='job-error'||x.op==='close-error')t.failures++;
  }
  const maintenance=log.find(x=>['maintenance','consolidation','run_auto_dream','auto_dream'].includes(x.op));
  const tools=log.flatMap(x=>x.op==='normalized-fence'?[x.tool.name]:
    x.op==='response'?x.output[0].message.tool_calls?.map(v=>v.function.name)||[]:[]);
  cases.push({engine,series,story,inserted,changed,neighbor,tools,
    modes:log.filter(x=>x.op==='search').map(x=>x.diagnostics?.mode).filter(Boolean),
    encoded:log.filter(x=>x.op==='search').map(x=>x.diagnostics?.encoded).filter(v=>v!==undefined),
    writes:success.length,revisions:success.filter(x=>x.replaces).length,
    nonemptyNotes:snapshots.map(x=>x.files.filter(f=>f.text.trim()).length),
    consolidation:maintenance?.op,maintenance:maintenance?.summary?.scanned,
    dream:maintenance?.answer?.status||maintenance?.metadata?.dream?.summary,
    success:maintenance?.success??maintenance?.summary?.scanDone,elapsedMs:log.at(-1).elapsedMs});
}
for(const t of sums.values()){
  assert.equal(t.n,10);
  assert.equal(t.supported,7);
  assert.equal(t.absent,3);
  assert.equal(graded.filter(v=>v.series===t.series&&v.engine===t.engine&&v.phase==='before').length,3);
  t.answerMs=Math.round(t.answerMs);
}
for(const [file,values] of Object.entries({summary:[...sums.values()],graded,costs,cases})){
  fs.writeFileSync(file+'.json',JSON.stringify(values,null,2)+'\n');
}
console.table([...sums.values()].map(({series,engine,correct,before,after,refusals,exposed,converted,failures,writeIn,writeOut})=>
  ({series,engine,correct,before,after,refusals,exposed,converted,failures,writeIn,writeOut})));
