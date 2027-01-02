import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {exactEdit} from '../skills/orca-pod/scripts/exact-edit.mjs';

test('a renamed identifier is exact, with no inferred API suffix or changed arguments',()=>{
  const q={kind:'identifier',line:'  use(input, preset, result);',from:'preset',to:'application'};
  const r=exactEdit({...q,candidates:['  use(input, applicationAPI, result);',
    '  use(input, Application, result);','  use(input, application, result);',
    '  use(out, application, result);','use(input, application, result);']});
  assert.deepEqual(r.valid,[false,false,true,false,false]);
  assert.match(r.instruction,/"application"/);
  assert.ok(!r.instruction.includes('applicationAPI'));
});
test('new string includes only explicitly requested punctuation and keeps the delimiter',()=>{
  const q={kind:'literal',line:"  status = 'old',",from:"'old'",to:"'new (v2)'"};
  const r=exactEdit({...q,candidates:["  status = 'new (v2).',","  status = 'new (v2)'",
    "  status = 'new (v2)',",'  status = "new (v2)",']});
  assert.deepEqual(r.valid,[false,false,true,false]);
  assert.deepEqual(exactEdit({...q,to:"'v2.'",candidates:["  status = 'v2.',"]}).valid,[true]);
});
test('refuse ambiguous, absent and multiline tokens and support explicit UTF-16 offsets',()=>{
  const q={line:'log(x, x);',kind:'identifier',from:'x',to:'y'};
  for(const patch of [{},{from:'og'},{from:'missing'},{to:'a+b'},{to:'y\nz'},{column:0},{from:'x',to:'x'}])
    assert.throws(()=>exactEdit({...q,...patch}));
  assert.deepEqual(exactEdit({...q,column:7,candidates:['log(y, x);','log(x, y);']}).valid,[false,true]);
  assert.throws(()=>exactEdit({kind:'literal',line:"s='a'",from:"'a'",to:"'b' + 'c'"}));
});
test('CLI validates a batch without returning a replacement line',()=>{
  const script=fileURLToPath(new URL('../skills/orca-pod/scripts/exact-edit.mjs',import.meta.url));
  const jobs=[{line:'call(old);',from:'old',to:'next',kind:'identifier',candidates:['call(next);']}];
  const result=execFileSync(process.execPath,[script],{input:JSON.stringify(jobs),encoding:'utf8'});
  assert.deepEqual(JSON.parse(result)[0].valid,[true]);
  assert.ok(!result.includes('call(next);'));
});
test('explicit preview preserves formatting when all model proposals fail',()=>{
  const q={kind:'identifier',line:'  if (state is Result) {',from:'state',to:'result',
    candidates:['  if(result is Result) {']};
  assert.equal(exactEdit(q).preview,undefined);
  assert.equal(exactEdit({...q,preview:true}).preview,'  if (result is Result) {');
  assert.throws(()=>exactEdit({...q,preview:'true'}));
  assert.throws(()=>exactEdit({...q,line:'(state, state)',preview:true}));
  const literal={kind:'literal',line:"  label: 'old',",from:"'old'",to:"'new.'",preview:true};
  assert.equal(exactEdit(literal).preview,"  label: 'new.',");
});
test('respects Unicode boundaries and the specified UTF-16 column',()=>{
  const q={kind:'identifier',line:'  /* \u{1f3a5} */ call($old, old, old2, \u03b1old);',
    from:'old',to:'next',preview:true};
  const answer=exactEdit({...q,column:q.line.indexOf(', old,')+2});
  assert.equal(answer.preview,'  /* \u{1f3a5} */ call($old, next, old2, \u03b1old);');
  assert.throws(()=>exactEdit({...q,column:q.line.indexOf(', old,')+1}));
  assert.throws(()=>exactEdit({...q,from:'\u03b1'}));
});
test('literal edits keep escapes and reject changed quotation style',()=>{
  const q={kind:'literal',line:String.raw`  label: 'it\'s ok',`,from:String.raw`'it\'s ok'`,
    to:String.raw`'it\'s ready!'`,preview:true};
  assert.equal(exactEdit(q).preview,String.raw`  label: 'it\'s ready!',`);
  assert.throws(()=>exactEdit({...q,to:'"ready"'}));
  assert.throws(()=>exactEdit({...q,to:"'multi\nline'"}));
});
