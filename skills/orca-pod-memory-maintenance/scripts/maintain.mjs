#!/usr/bin/env node
import {request} from '../../orca-pod/scripts/store/client.mjs';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
try {
  const [profile,action,input,...extra]=process.argv.slice(2);
  if(extra.length || action && !['--apply','--preview'].includes(action) || input && input!=='-')
    throw Error('Usage: maintain.mjs [Light|Balanced|Deep|Custom] [--preview|--apply] [-]');
  const fields=input?JSON.parse(readFileSync(0,'utf8')):{};
  const result=await request(process.cwd(),{operationId:randomUUID(),...fields,command:'maintenance',profile,apply:action==='--apply'});
  console.log(JSON.stringify(result,null,2));
} catch(e){console.error('MEMORY MAINTENANCE ERROR:',e.message);process.exitCode=1;}
