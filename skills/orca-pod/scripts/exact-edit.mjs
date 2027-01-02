#!/usr/bin/env node
// A literal handoff for an already inspected, one-token change. No parser,
// repository access or write authority is involved.
import {readFileSync} from 'node:fs';

const identifier=/^[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*$/u;
const literal=/^(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")$/u;
const single=s=>typeof s==='string' && s.length>0 && s.length<=16384 && !/[\r\n\u0000\u2028\u2029]/.test(s);
const tail=/[$\p{ID_Continue}\u200c\u200d]$/u;
const head=/^[$\p{ID_Continue}\u200c\u200d]/u;

export function exactEdit({kind,line,from,to,column,candidates=[],preview=false}) {
  if(typeof preview!=='boolean') throw Error('Invalid preview flag');
  if(![line,from,to].every(single) || from===to) throw Error('Expected distinct single-line tokens');
  const id=kind==='identifier';
  if(id ? !identifier.test(from)||!identifier.test(to)
    : kind!=='literal'||!literal.test(from)||!literal.test(to)||from[0]!==to[0])
    throw Error('Invalid token or quoting');
  if(column!==undefined && (!Number.isSafeInteger(column)||column<0)) throw Error('Invalid column');
  if(!Array.isArray(candidates)||candidates.length>64||candidates.some(c=>typeof c!=='string'||c.length>32768))
    throw Error('Invalid candidates');
  let offset;
  for(let i=line.indexOf(from);i>=0;i=line.indexOf(from,i+1)){
    if(column!==undefined && i!==column) continue;
    if(id && (tail.test(line.slice(0,i)) || head.test(line.slice(i+from.length)))) continue;
    if(offset!==undefined) throw Error('Ambiguous token. Inspect the source and specify a column');
    offset=i;
  }
  if(offset===undefined) throw Error('Source token changed or absent');
  const instruction='Replace exactly one '+kind+'. Keep the rest of the line byte for byte.\n'+
    'Old token = '+JSON.stringify(from)+'\nNew token = '+JSON.stringify(to)+
    (column===undefined?'':'\nZero-based UTF-16 column = '+column);
  const end=offset+from.length;
  const valid=candidates.map(candidate=>candidate.length===line.length-from.length+to.length &&
    candidate.startsWith(line.slice(0,offset)) && candidate.startsWith(to,offset) &&
    candidate.slice(offset+to.length)===line.slice(end));
  return {instruction,valid,...(preview?{preview:line.slice(0,offset)+to+line.slice(end)}:{})};
}

if(import.meta.main) {
  try {
    const jobs=JSON.parse(readFileSync(0,'utf8'));
    if(!Array.isArray(jobs)||!jobs.length||jobs.length>256) throw Error('Expected a batch of 1–256 edits');
    console.log(JSON.stringify(jobs.map(exactEdit)));
  } catch(e) {
    console.error(e instanceof SyntaxError?'Invalid JSON':e.message);
    process.exitCode=2;
  }
}
