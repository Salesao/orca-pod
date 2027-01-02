import fs from 'node:fs';
import assert from 'node:assert/strict';
import {basename} from 'node:path';
assert.equal(basename(process.cwd()),'native-cycle');
const gold=JSON.parse(fs.readFileSync(basename(process.cwd())==='second'?'../oracle/answers.json':'oracle/answers.json'));
const read=f=>fs.readFileSync(f,'utf8').trim().split('\n').map(s=>JSON.parse(s));
const sums={},pairs=[];
for(const file of fs.readdirSync('evidence').filter(f=>f.endsWith('.jsonl')).sort()){
  const normal=read('answers/'+file);
  const expanded=read('evidence/'+file);
  assert.equal(normal.length,expanded.length);
  for(const [i,row] of expanded.entries()){
    const {engine,series,story,phase,index,question,context,usage}=row;
    const key=series+'/'+engine;
    const base=normal[i];
    assert.equal(question,base.question);
    assert.equal(row.limit,base.limit);
    const expected=gold[story][phase][index];
    const actual=(row.answer||'').trim();
    const previous=(base.answer||'').trim();
    const known=expected!=='UNKNOWN';
    const item=sums[key]??={n:0,correct:0,known:0,refusals:0,mentions:0,clipped:0,input:0,output:0,gains:0,losses:0};
    item.n++;item.input+=usage.prompt_tokens;item.output+=usage.completion_tokens;
    item.correct+=+(actual===expected);
    item.known+=+(known&&actual===expected);
    item.refusals+=+(!known&&actual===expected);
    item.mentions+=+(known&&context.includes(expected));
    item.clipped+=+(row.bytes>row.limit);
    item.gains+=+(actual===expected&&previous!==expected);
    item.losses+=+(actual!==expected&&previous===expected);
    pairs.push({key,story,phase,index,question,expected,actual,previous});
  }
}
assert.equal(pairs.length,80);
for(const value of Object.values(sums))assert.equal(value.n,10);
fs.writeFileSync('evidence-comparison.json',JSON.stringify({sums,pairs},null,2)+'\n');
console.table(sums);
