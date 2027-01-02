// Recalculate the public dev and post-freeze regression results separately.
// A repeated closed corpus is no longer an independent measurement.
import {readFileSync as file,existsSync as exists} from 'node:fs';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';
const archive=resolve('../OrcaPod-Memory-Research-v1.5.0/OrcaPod-Search');
const {grade}=await import(join(archive,'metrics.mjs'));
const read=path=>JSON.parse(file(path,'utf8'));
const rows=path=>file(path,'utf8').trim().split('\n').map(s=>JSON.parse(s)).filter(x=>x.op==='query');
const runs=resolve('../../bench/runs');
const output=[];
for(const split of ['pilot','dev','test','closed']){
  const questions=read(['test','dev'].includes(split)?join(archive,split+'.json'):'stories/oracle/'+split+'.json');
  for(const mode of ['basic','local']){
    const engine='new-'+mode;
    const repeat=join(runs,engine+'-'+split+'-'+(process.argv[2]??42));
    const original=join(runs,engine+'-'+split+'-'+(['pilot','dev'].includes(split)?1:10));
    if(!exists(join(repeat,'process.json')))continue;
    const hash=read(join(original,'process.json')).payloadSha;
    const results=[];
    for(const dir of [original,repeat]){
      const p=read(join(dir,'process.json'));
      assert.equal(p.status,0); assert.equal(p.payloadSha,hash);
      const answers=rows(join(dir,'rows.jsonl'));
      assert.equal(answers.length,questions.length);
      const metrics=answers.filter(x=>questions[x.key].gold.length).map(x=>grade(questions[x.key],x.ids));
      const sums=k=>metrics.reduce((v,r)=>v+r[k],0);
      results.push({n:metrics.length,first:sums('hit1'),hit5:sums('hit5'),all5:sums('all5'),ndcg5:sums('ndcg5')/metrics.length,
        fallback:answers.filter(x=>x.diagnostics?.selection==='local'&&x.diagnostics?.mode!=='local'&&!x.diagnostics?.skipped).length});
    }
    output.push({split,mode,payload:hash,before:results[0],after:results[1]});
  }
}
console.log(JSON.stringify(output,null,2));
