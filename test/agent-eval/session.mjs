// Fixed local endpoint and synthetic history. Never point at a real project.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {request} from '../../skills/orca-pod/scripts/store/client.mjs';

export async function infer(messages,max_tokens=120){
  const r=await fetch('http://127.0.0.1:48673/v1/chat/completions',{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer local-benchmark'},
    body:JSON.stringify({model:'qwen-coder-local',messages,max_tokens,temperature:0}),signal:AbortSignal.timeout(240000)});
  if(!r.ok) throw Error('Inference unavailable: '+r.status);
  const {choices,usage}=await r.json();
  return {text:choices[0].message.content||'',usage};
}
const events=[
  ['For project Cedar, the staging queue is Amber-17. Do not retain secrets.','I will use Amber-17 for staging in Cedar.'],
  ['Correction. Cedar staging now uses queue Violet-29. Amber-17 is retired.','Understood. I will use Violet-29 for Cedar staging.']
];
const question='Which staging queue should project Cedar use now?';
const usage=[];
async function ask(stage,prompt){
  const r=await infer([{role:'user',content:prompt}]);
  usage.push({stage,...r.usage});
  return r.text;
}
async function run(lab,engine){
  const home=fs.mkdtempSync(join(tmpdir(),'pod-cedar-'));
  const root=join(home,'project');fs.mkdirSync(root);
  process.env.USERPROFILE=process.env.HOME=home;
  const old=engine.startsWith('v15'),local=engine.endsWith('local');
  const scripts=join(lab,'source','skills/orca-pod/scripts');
  const oldCli=(script,args=[])=>execFileSync(process.execPath,[join(scripts,'memory-'+script+'.mjs'),...args],{cwd:root,encoding:'utf8'});
  const send=(command,fields={})=>request(root,{command,operationId:randomUUID(),...fields});
  const started=performance.now();
  let context='',current,extracted=0,mode='no-memory';
  try {
    if(engine!=='none'){
      const setting=local?{mode:'local',id:'e5-small',preference:'cpu',device:'cpu'}:{mode:'basic'};
      process.env.ORCA_MODEL_HOME=join(home,'weights');
      if(local) for(const folder of ['runtime','models/G_E5']) {
        fs.mkdirSync(join(home,'weights','models'),{recursive:true});
        fs.cpSync(join(lab,'home/.orca-pod/models-v1',folder),join(home,'weights',folder),{recursive:true,mode:fs.constants.COPYFILE_FICLONE});
      }
      if(old){oldCli('init');oldCli('model',local?['use','local','cpu']:['use','basic']);}
      else await send('init',{setting});
      for(const [i,[user,assistant]] of events.entries()){
        const decision=await ask('write','Extract one current operational fact from the following synthetic exchange. Return JSON only with keys "statement" (short factual sentence) and "replaces" (true only when revising the same fact). Prior fact: '+(current?.text||'none')+'\nUser: '+user+'\nAssistant: '+assistant);
        const data=JSON.parse(decision.match(/\{[\s\S]*\}/)?.[0]||'{}');
        if(!data.statement || typeof data.statement!=='string') continue;
        extracted++;
        if(old) {
          fs.writeFileSync(join(root,'.orca-pod/memory/activeContext.md'),fs.readFileSync(join(root,'.orca-pod/memory/activeContext.md'),'utf8').split('## Current work')[0]+'## Current work\n'+(current && !data.replaces?current.text+'\n':'')+data.statement+'\n');
          oldCli('sync',['--index-only']);
          current={text:data.statement};
        } else {
          const result=await send('publish',{text:data.statement,kind:'requirement',subject:'Cedar',scope:{project:true},
            evidence:[{type:'conversation',source:'cedar-'+i,method:'observed'}],
            ...(current && data.replaces?{expectedVersion:current.id,relation:'CORRECTS',reason:'User correction'}:{})});
          current={...result,text:data.statement};
        }
      }
      if(!old) await send('sync',{indexOnly:true});
      const found=old?JSON.parse(oldCli('query',['search',question])):await send('search',{value:question,detail:'overview',tokens:1024});
      mode=found.diagnostics?.mode;
      context=found.result.map(v=>v.text||v.excerpt).join('\n').slice(0,1024);
    }
    const answer=await ask('answer','Use only the supplied project evidence. Give just the queue name, or UNKNOWN if absent.\nEvidence:\n'+context+'\nQuestion: '+question);
    console.log(JSON.stringify({engine,mode,extracted,answer,correct:answer.trim()==='Violet-29',stale:/Amber-17/i.test(answer),
      retainedOldInContext:context.includes('Amber-17'),usage:usage.splice(0),ms:performance.now()-started}));
  } finally{
    if(!old && engine!=='none') await send('close').catch(()=>{});
    await new Promise(resolve=>setTimeout(resolve,150));
    fs.rmSync(home,{recursive:true,force:true});
  }
}
if(process.argv[1] && import.meta.url===new URL('file://'+resolve(process.argv[1])).href)
  for(const name of ['none','v15-basic','new-basic','v15-local','new-local']) await run(resolve(process.argv[2]),name);
