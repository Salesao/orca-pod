#!/usr/bin/env node
import {resolveProject} from './store/project.mjs';
import {readSelection} from './memory-model.mjs';
import {request} from './store/client.mjs';
try {
  if(process.argv.length!==2) throw Error('Usage: memory-init.mjs');
  const cwd=process.cwd();
  const p=resolveProject(cwd);
  const status=await request(cwd,{command:'status',expectedBinding:p.binding});
  if(status.migrationRequired) throw Error('MIGRATION_REQUIRED: run orca-pod-memory-migrate manually');
  if(status.status==='new' || !status.result?.worktreeOverride) {
    // Registration is shared. A sibling may have initialized the project
    // after this tree made an explicit selection and before its first init.
    const setting=readSelection(p.root,p.binding,{optional:true});
    if(setting || status.status==='new') {
      await request(cwd,{command:'init',setting:setting??{mode:'basic'},expectedBinding:p.binding,
        onlyIfUnconfigured:true,generation:status.result?.generation});
    }
  }
  console.log(JSON.stringify(await request(cwd,{command:'status',expectedBinding:p.binding})));
} catch(e) { console.error('MEMORY INIT ERROR:',e.message);process.exitCode=1; }
