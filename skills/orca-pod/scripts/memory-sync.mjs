#!/usr/bin/env node
import fs from 'node:fs';
import {request} from './store/client.mjs';

const usage='Usage: memory-sync.mjs [--record -] [--index-only] [--drop-vectors] [--timeout <sec>]';
function parse(args) {
  let record=false,indexOnly=false,dropVectors=false,timeoutMs=120000;
  for(let i=0;i<args.length;i++) {
    if(args[i]==='--record' && args[i+1]==='-' && !record) {record=true;i++;}
    else if(args[i]==='--index-only' && !indexOnly) indexOnly=true;
    else if(args[i]==='--drop-vectors' && !dropVectors) dropVectors=true;
    else if(args[i]==='--timeout' && i+1<args.length) timeoutMs=Number(args[++i])*1000;
    else throw new Error(usage);
  }
  if(!Number.isFinite(timeoutMs) || timeoutMs<=0) throw new Error(usage);
  return {record,indexOnly,timeoutMs,dropVectors};
}
async function main() {
  if(process.argv[2]==='--help') {console.log(usage);return;}
  const opt=parse(process.argv.slice(2)), root=process.cwd();
  const state={record:opt.record?'failed':'not-requested',index:'not-run',graph:opt.indexOnly?'not-requested':'not-run',overall:'failure'};
  try {
    if(opt.record) {
      const record=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(0)));
      const result=await request(root,{command:'record',record,operationId:'record-'+record.taskId});
      state.record=result.replayed?'unchanged':'created';
      state.backup=result.backup;
    }
    const result=await request(root,{command:'sync',...opt});
    Object.assign(state,result);
    if(result.graph?.status==='unavailable') throw Error('Graphify unavailable; committed data retained');
    state.overall='success';
  } finally { console.log(JSON.stringify(state)); }
}
try { await main(); } catch(e) { console.error('MEMORY SYNC ERROR:',e.message);process.exitCode=1; }
