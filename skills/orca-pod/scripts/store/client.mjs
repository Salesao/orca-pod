import net from 'node:net';
import {join} from 'node:path';
import {paths,load} from './recovery-files.mjs';
const generations=new Map();
// One client can have many requests in flight before the first connect.
// Share just the start attempt. The OS socket arbitrates between clients.
const starting=new Map();
import {spawn} from 'node:child_process';
import {randomUUID,createHmac} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {probe,resolveProject,secureDir} from './project.mjs';

export const sign=(key,msg)=>createHmac('sha256',key).update(JSON.stringify(msg)).digest('hex');
function send(project,packet,signal) {
  return new Promise((resolve,reject)=>{
    const sock=net.createConnection(project.socket);
    let response='';
    const abort=()=>sock.destroy(Error('Request cancelled'));
    signal?.addEventListener('abort',abort,{once:true});
    sock.setEncoding('utf8');
    sock.setTimeout(packet.msg.q.command==='migrate'?1800000:300000,()=>sock.destroy(Error('Memory service timeout')));
    sock.on('connect',()=>{
      starting.delete(project.socket);
      sock.write(JSON.stringify(packet)+'\n');
    });
    sock.on('data',s=>{response+=s;});
    sock.on('error',reject);
    sock.on('close',()=>signal?.removeEventListener('abort',abort));
    sock.on('end',()=>{
      let reply;
      try { reply=JSON.parse(response); }
      catch {
        return reject(Object.assign(Error('INCOMPLETE_REPLY: check operation status before resubmitting'),{code:'INCOMPLETE_REPLY'}));
      }
      try {
        const {id,result,error,closing}=reply;
        if(id!==packet.msg.id) throw Error('Mismatched response');
        if(closing===true) throw Object.assign(Error('Owner is shutting down'),{code:'OWNER_CLOSING'});
        if(error) throw Error(error);
        resolve(result);
      } catch(e) { reject(e); }
    });
  });
}
// The trusted host supplies identity and explicit user interaction independently of task data.
export async function request(root,q,host={}) {
  if(!q || typeof q.command!=='string') throw Error('Missing command');
  const create=q.command==='init'||(q.command==='migrate' && q.apply===true);
  if(create) probe();
  if(q.command==='init'&&!q.operationId) q={...q,operationId:randomUUID()};
  const project=resolveProject(root,{create,migrate:q.command==='migrate',expectedBinding:q.expectedBinding});
  if(!project.projectId) {
    const migrationRequired=project.status==='legacy';
    if(q.command==='status') return {protocol:1,status:project.status,migrationRequired,result:null};
    throw Error(migrationRequired?'MIGRATION_REQUIRED: run orca-pod-memory-migrate manually':'MEMORY_NOT_CONFIGURED: run setup');
  }
  secureDir(project.dir);
  const session=host.session||process.env.ORCA_SESSION_ID||String(process.ppid);
  const role=host.role||process.env.ORCA_MEMORY_ROLE||'standalone';
  const reviewId=host.reviewId||process.env.ORCA_REVIEW_ID;
  if(reviewId && !['status','close','review'].includes(q.command)) {
    if(q.reviewId && q.reviewId!==reviewId) throw Error('Conflicting reviewId');
    q={...q,reviewId};
  }
  const key=project.projectId+'/'+session;
  let generation=generations.get(key);
  if(generation===undefined && !['status','restore','close','reconstruct'].includes(q.command)) {
    // Capture the epoch before transport or owner startup. Never repair a
    // witness here. Only the single owner can resolve divergent replicas.
    try { generation=load(join(paths(project).registry,'ack.json')).generation; }
    catch { generation=1; }
  }
  const msg={generation,id:host.requestId||randomUUID(),protocol:1,root:project.root,projectId:project.projectId,
    session,role,task:host.task||process.env.ORCA_TASK_ID||session,
    agent:host.agent||process.env.ORCA_AGENT_ID||role,userApproved:host.userApproved===true,
    changesOnly:host.changesOnly===true||process.env.ORCA_CHANGES_ONLY==='1',q};
  const packet={msg,signature:sign(project.token,msg)};
  // The owner can exit after COMMIT but before the reply reaches the client.
  // Keep the signed request and operation ID stable across a single replay.
  const replayable=q.command==='status' ||
    (q.operationId && ['init','publish','batch','configure','attribute','link','state','record','utility'].includes(q.command)) ||
    ['search','context','topics','recent','links','show'].includes(q.command);
  let started=false,reason,retried=false;
  for(let i=0;i<100;i++) {
    host.signal?.throwIfAborted();
    try {
      const result=await send(project,packet,host.signal);
      const seen=q.command==='status'?result.result?.generation:result.generation??generation;
      if(q.command==='close') generations.delete(key);
      else if(seen && seen>=(generations.get(key)??0)) {
        generations.set(key,seen);
        if(generations.size>4096) generations.delete(generations.keys().next().value);
      }
      return result;
    }
    catch(e) {
      // The owner refused this frame before dispatch. Wait for the successor.
      if(e.code==='OWNER_CLOSING') {
        started=false;
        await delay(Math.min(100,10+i*5));
        continue;
      }
      if(!retried && replayable && ['INCOMPLETE_REPLY','ECONNRESET','EPIPE'].includes(e.code)) {
        retried=true;
        started=false;
        await delay(30);
        continue;
      }
      if(!['ECONNREFUSED','ENOENT'].includes(e.code)) throw e;
      if(reason) throw Error(reason);
      if(!started && !starting.has(project.socket)) {
        const proc=spawn(process.execPath,[fileURLToPath(new URL('./service.mjs',import.meta.url))],
          {cwd:project.root,detached:true,windowsHide:true,stdio:['ignore','ignore','pipe']});
        starting.set(project.socket,proc);
        const clear=()=>{if(starting.get(project.socket)===proc) starting.delete(project.socket);};
        proc.once('exit',clear);
        proc.once('error',clear);
        proc.stderr.setEncoding('utf8').on('data',s=>{if(s.includes('STARTUP:')) reason=s.split('STARTUP:').pop().trim();});
        proc.stderr.unref(); proc.unref(); proc.on('error',e=>{reason=e.message;});
        started=true;
      }
      await delay(Math.min(100,10+i*5));
    }
  }
  throw Error('SERVICE_BUSY: owner unavailable');
}
