#!/usr/bin/env node
import fs from 'node:fs';
import {createInterface} from 'node:readline/promises';
import {request} from './store/client.mjs';
import {probe} from './store/project.mjs';

async function main([command,flag,...extra]) {
  if(command==='probe') return probe();
  if(!command || extra.length || flag && !['-','--interactive'].includes(flag))
    throw Error('Usage: memory.mjs COMMAND [- | --interactive]');
  let data={},userApproved=false;
  if(flag==='--interactive'){
    if(!process.stdin.isTTY || !process.stderr.isTTY) throw Error('A local interactive terminal is required');
    const rl=createInterface({input:process.stdin,output:process.stderr});
    try {
      data=JSON.parse(await rl.question('One JSON object for '+command+': '));
      const target=data.knowledgeId||data.expectedVersion||data.backupId||data.reviewId||command;
      if(['restore','erase','reconstruct'].includes(command)){
        const preview=await request(process.cwd(),{...data,command,apply:false});
        console.error(JSON.stringify(preview));
        data.apply=true;
      }
      if(command==='confirm') {
        const question=await request(process.cwd(),{command:'question',questionId:data.questionId});
        console.error(JSON.stringify({question,scope:data.scope,requirement:data.requirement,replyRef:data.replyRef}));
      }
      userApproved=await rl.question('Type '+target+' to approve '+command+' for this target: ')===target;
      if(!userApproved) throw Error('Cancelled');
    } finally {rl.close();}
  } else if(flag==='-') data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(0)));
  if(!data || typeof data!=='object'||Array.isArray(data)) throw Error('Expected object');
  if(command==='migrate') throw Error('Use the manual migration skill');
  return request(process.cwd(),{...data,command},{userApproved});
}
try {console.log(JSON.stringify(await main(process.argv.slice(2))));}
catch(e){console.error('MEMORY ERROR:',e.message);process.exitCode=1;}
