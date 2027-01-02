// Evaluate reviewed branches only. Require byte-for-byte fixture identity before
// compiling any expression. No model output, patch or worktree content is run.
import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const [root,split,label]=process.argv.slice(2);
const allow={
  pilot:['9e4190f96201171234eb1dd820971ffa3722dfe4daac994ca0cfe2d1b5b1edfe','47f2dde1b61946b4f844d9d19d553bced9fbf49054b1bfb3c40861d763aca783'],
  main:['c5269b10cf4e8113266aadafc9131897b053feb217cd76988b6bd3ceb7a625d5','41044871594f557f29a11c14b70050f046266679ff464e3b41da5f0349bfc692']
};
const sha=data=>createHash('sha256').update(data).digest('hex');
const [{tasks},oracle]=['work','sealed'].map((side,i)=>{
  const data=fs.readFileSync(join(root,'inputs',side,split+'.json'));
  assert.equal(sha(data),allow[split][i]);
  return JSON.parse(data);
});
const windows=tasks.map((row,i)=>{
  const ref=oracle[i];
  assert.equal(row.id,ref.id);
  const variants=[row.current,...row.edits];
  const outputs=variants.map(expr=>{
    const f=new Function(row.args,'"use strict"; return '+expr+';');
    return ref.tests.map(args=>JSON.stringify(f(...structuredClone(args))));
  });
  assert.equal(new Set(outputs.map(v=>JSON.stringify(v))).size,4);
  const expected=outputs[variants.indexOf(ref.expected)];
  const failures=expected.map((v,j)=>v!==outputs[0][j]);
  assert(failures.includes(true)&&failures.includes(false),row.action);
  return variants.map((expr,n)=>{
    const source='export function '+row.action+'('+row.args+'){return '+expr+';}\n';
    const f2p=failures.filter(Boolean).length, p2p=failures.length-f2p;
    const pass=outputs[n].map((v,j)=>v===expected[j]);
    return {fileHash:sha(source),f2p,p2p,passedF:pass.filter((x,j)=>x&&failures[j]).length,
      passedP:pass.filter((x,j)=>x&&!failures[j]).length,resolved:pass.every(Boolean)};
  });
});
if(label){
  const dir=join(root,label);
  const cfg=JSON.parse(fs.readFileSync(join(dir,'protocol.json')));
  assert.equal(cfg.split,split);
  for(const [i,arms] of cfg.orders.entries()) for(const arm of arms){
    const p=join(dir,(i+1)+'-'+arm);
    const logs=fs.readFileSync(join(p,'rows.jsonl'),'utf8').trim().split('\n').map(s=>JSON.parse(s));
    assert.equal(logs.at(-1).op,'finished');
    const edits=logs.filter(l=>l.op==='edit');
    assert.equal(edits.length,cfg.size);
    for(const [index,e] of edits.entries()){
      assert.equal(e.id,index+1);
      const n='?ABC'.indexOf(e.choice);
      assert(n>=0 && e.choice.length===1 && e.changed===(n>0));
      const result=windows[index][n];
      assert.equal(e.fileHash,result.fileHash);
      console.log(JSON.stringify({seq:i+1,arm,id:e.id,...result}));
    }
  }
}
