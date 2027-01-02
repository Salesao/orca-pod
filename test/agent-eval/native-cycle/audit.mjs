// Independent trace and manifest checks after grading. Reads only synthetic trial outputs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {basename} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';

assert.equal(basename(process.cwd()),'native-cycle');
const history=JSON.parse(fs.readFileSync(new URL('history.json',import.meta.url)));
const read=file=>fs.readFileSync(file,'utf8').trim().split('\n').map(s=>JSON.parse(s));
const profiles=fs.readdirSync('events').filter(f=>f.endsWith('.jsonl')).sort();
const observations=[];
const counters={trials:0,turns:0,questions:0,requests:0,rawTextInRequests:0,readInbox:0,patchAttempts:0,patchFailures:0};
for(const file of profiles){
  const events=read('events/'+file);
  const {engine,series,story}=events[0];
  const fixture=history.find(s=>s.id===story);
  assert.equal(file,series+'-'+engine+'-'+story+'.jsonl');
  assert.equal(events.at(-1).op,'end');
  assert.equal(events.at(-1).calls,events.filter(e=>e.op==='response').length,file);
  const before=events.findIndex(e=>e.op==='retrieval'&&e.phase==='before');
  const update=events.findIndex(e=>e.phase==='update');
  const consolidate=events.findIndex(e=>e.phase==='consolidate');
  const after=events.findIndex(e=>e.op==='retrieval'&&e.phase==='after');
  assert.ok(before>0&&update>before&&consolidate>update&&after>consolidate,file);
  const future=fixture.turns[1][0].match(/[A-Za-z]+-\d+/)[0];
  assert.ok(!JSON.stringify(events.slice(0,update)).includes(future),file+' future value exposed');
  let raw=0,readInbox=0,patchAttempts=0,patchFailures=0,calls=0;
  let previous;
  for(const event of events){
    assert.equal(event.engine,engine);
    assert.equal(event.series,series);
    assert.equal(event.story,story);
    if(event.op==='request'){
      previous=event;calls++;
      const content=JSON.stringify(event.messages);
      if(fixture.turns.some(([user])=>content.includes(user)))raw++;
      for(const question of fixture.questions)assert.ok(!content.includes(question),'Search question in writer input');
      if(['transport','common'].includes(series))assert.ok((event.maxTokens??event.max_tokens)<=256);
      const feedback=event.messages.at(-1);
      if(feedback.name==='reme_apply_patch'&&feedback.content.includes('expected a nonempty'))patchFailures++;
    }
    if(event.op==='response'){
      assert.ok(previous?.op==='request');
      if(['transport','common'].includes(series))assert.ok(event.usage.completion_tokens<=256);
      if(['native','transport-native','hint'].includes(series))assert.ok(event.usage.completion_tokens<=1024);
      previous=event;
    }
    if(event.op==='normalized-fence'){
      assert.ok(series.startsWith('transport'));
      const fence=previous.output[0].message.content.match(/^\s*```json\s*([\s\S]+?)\s*```\s*$/);
      assert.ok(fence&&isDeepStrictEqual(event.tool,JSON.parse(fence[1])));
      if(event.tool.name==='reme_read_inbox')readInbox++;
      if(event.tool.name==='reme_apply_patch')patchAttempts++;
    }
  }
  assert.equal(calls,events.at(-1).calls);
  for(const stage of ['insert','update','consolidate'])
    if(['common','transport'].includes(series))assert.ok(events.filter(e=>e.phase===stage&&e.op==='request').length<=3);
  const rows=events.filter(e=>e.op==='retrieval');
  assert.equal(rows.length,1+fixture.questions.length);
  const answers=read('answers/'+file);
  for(const [i,row] of rows.entries()){
    const response=answers[i],digest=createHash('sha256').update(JSON.stringify(row)).digest('hex');
    assert.equal(digest,response.sha);
    assert.equal(response.context,Buffer.from(row.text).subarray(0,response.limit).toString('utf8').replace(/\ufffd$/,''));
    assert.equal(response.question,row.question);
    assert.ok(response.usage.completion_tokens<=20);
  }
  observations.push({file,calls,raw,readInbox,patchAttempts,patchFailures});
  counters.trials++;counters.turns+=fixture.turns.length;counters.questions+=rows.length;counters.requests+=calls;
  counters.rawTextInRequests+=raw;counters.readInbox+=readInbox;counters.patchAttempts+=patchAttempts;
  counters.patchFailures+=patchFailures;
}
const groups=JSON.parse(fs.readFileSync('summary.json'));
assert.equal(groups.length,26);
assert.equal(counters.trials,69);
assert.equal(counters.questions,230);
assert.equal(groups.reduce((sum,row)=>sum+row.n,0),260);
for(const trial of [1,2,3]){
  const control=read('answers/control-'+trial+'.jsonl');
  assert.equal(control.length,10);
  assert.ok(control.every(r=>!r.context&&!r.hits));
}
fs.writeFileSync('audit.json',JSON.stringify({counters,observations},null,2)+'\n');
console.log(counters);
