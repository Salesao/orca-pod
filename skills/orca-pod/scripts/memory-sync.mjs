#!/usr/bin/env node
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { existsSync, realpathSync } from 'node:fs';
import { projectRoot, localPath, publishNewFile, acquireMemoryLock } from './memory-files.mjs';
import { validateMemory, sameRecordPayload } from './memory-format.mjs';
import { collectCorpus, buildIndex, readIndex } from './memory-index.mjs';
import { publishIndex } from './memory-vectors.mjs';
import { ensureGraphify } from './graphify-runner.mjs';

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
// A writer can die before or after linking the new record into place.
// Under the same exclusive lock, remove only its reserved temporary names.
// Unlinking the temporary name leaves any committed .json hard link intact.
function recoverRecordStaging(root) {
  const relative = '.orca-pod/memory/records';
  const directory = localPath(root, relative, {kind:'directory'});
  for (const entry of fs.readdirSync(directory, {withFileTypes:true})) {
    if (entry.isFile() && /^\.orca-memory-[0-9]+-[0-9a-f]{16}\.tmp$/.test(entry.name)) {
      fs.unlinkSync(localPath(root, relative+'/'+entry.name, {kind:'file'}));
    }
  }
}

export async function syncIndex(root, options) {
  let previous=null;
  try { previous=readIndex(root); } catch { /* Rebuild missing or incompatible derived data. */ }
  const built=buildIndex(collectCorpus(root),previous);
  return publishIndex(root,built,previous,options);
}

async function main() {
  if (process.argv[2]==='--help') {console.log(usage);return;}
  let opt; try {opt=parse(process.argv.slice(2));} catch(e) {console.error(e.message);process.exitCode=2;return;}
  let input=null, lock;
  const state={record:opt.record?'failed':'not-requested',index:'not-run',graph:opt.indexOnly?'not-requested':'not-run',overall:'failure'};
  try {
    if (opt.record) {
      try {
        const decoder=new TextDecoder('utf-8',{fatal:true});
        input=JSON.parse(decoder.decode(fs.readFileSync(0)));
      } catch { throw new Error('Invalid record JSON or UTF-8'); }
      if (!input || typeof input!=='object' || Array.isArray(input)) throw new Error('record must be a JSON object');
    }
    const root=projectRoot(process.cwd());
    localPath(root,'.orca-pod/memory',{kind:'directory'});
    lock=acquireMemoryLock(root);
    const directory=localPath(root,'.orca-pod/memory/.index',{kind:'directory',allowMissing:true});
    if (!fs.existsSync(directory)) fs.mkdirSync(directory,{mode:0o700});
    recoverRecordStaging(root);
    const validation=validateMemory(root);
    for(const warning of validation.warnings) console.error(`WARNING ${warning.path}: ${warning.message}`);
    if(validation.errors.length) throw new Error(validation.errors.map(e=>`${e.path}: ${e.message}`).join('; '));
    if(input!==null) {
      const existing=validation.records.find(r=>r.taskId===input.taskId);
      if(existing) {
        if(!sameRecordPayload(existing,input)) throw new Error(`Record conflict: ${input.taskId}`);
        state.record='unchanged';
      } else {
        const next=validateMemory(root,{newRecord:input});
        if(next.errors.length) throw new Error(next.errors.map(e=>`${e.path}: ${e.message}`).join('; '));
        const rel=`.orca-pod/memory/records/${input.taskId}.json`;
        publishNewFile(root,rel,Buffer.from(JSON.stringify({...input,recordedAt:new Date().toISOString()},null,2)+'\n'));
        state.record='created';
      }
    }
    try {
      const {changed,diagnostics}=await syncIndex(root,opt);
      state.index=changed?'updated':'unchanged';
      state.diagnostics=diagnostics;
    } catch(e) { state.index='failed'; throw e; }
    if(!opt.indexOnly) {
      try { const graph=await ensureGraphify({cwd:root,timeoutMs:opt.timeoutMs}); state.graph=graph.status; }
      catch(e) { state.graph='failed'; throw e; }
    }
    state.overall='success';
  } catch(e) {console.error(`MEMORY SYNC ERROR: ${e.message}`);process.exitCode=1;}
  finally {if(lock) {try {lock.release();} catch(e) {console.error(`MEMORY SYNC ERROR: lock release: ${e.message}`);state.overall='failure';process.exitCode=1;}} console.log(JSON.stringify(state));}
}
if(process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e=>{console.error(`MEMORY SYNC ERROR: ${e.message}`);process.exitCode=1;});
