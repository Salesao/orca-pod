// The private endpoint is also the ownership lease. A live owner is never displaced.
import net from 'node:net';
import fs from 'node:fs';
import {join} from 'node:path';
import {timingSafeEqual} from 'node:crypto';
import {atomic,resolveProject,probe,snapshot,checkPath} from './project.mjs';
import {sign} from './client.mjs';

process.umask(0o077);
const project=resolveProject(process.cwd());
const owner=join(project.dir,'owner.json');
const windows=process.platform==='win32';
let engine,closing=false,finishing=false,pending=0,idle,served=false;
const sessions=new Map();
const server=net.createServer(socket=>{
  let body='',sent=false;
  // An accepted connection owns a slot even while its first frame is in flight.
  pending++; clearTimeout(idle);
  const release=()=>{
    pending--;
    if(closing && !pending) void finish(); else schedule();
  };
  socket.once('close',()=>{if(!sent) release();});
  const connected=performance.now();
  socket.setTimeout(15000,()=>socket.destroy());
  socket.setEncoding('utf8');
  socket.on('error',()=>{});
  socket.on('data',async data=>{
    if(sent) return;
    body+=data;
    if(Buffer.byteLength(body)>16*1024*1024) return socket.destroy();
    if(!body.includes('\n')) return;
    sent=true;
    const controller=new AbortController();
    socket.on('close',()=>controller.abort());
    socket.setTimeout(300000);
    let id,lease;
    try {
      const {msg,signature}=JSON.parse(body);
      if(!/^[a-f0-9]{64}$/.test(signature)||!timingSafeEqual(Buffer.from(signature),Buffer.from(sign(project.token,msg)))) throw Error('Unauthenticated client');
      id=msg.id;
      if(msg.protocol!==1 || msg.projectId!==project.projectId) throw Error('Incompatible service or project');
      if(closing) return socket.end(JSON.stringify({id,closing:true}));
      const current=resolveProject(msg.root);
      if(current.projectId!==project.projectId) throw Error('Wrong project');
      const {q,role,agent,task,session,userApproved,changesOnly}=msg;
      if(q.command==='migrate') socket.setTimeout(1800000);
      if(!['standalone','planner','implementer','coordinator','worker','reviewer','chief','chief-reviewer','helper'].includes(role)
          || ![agent,task,session,id].every(x=>typeof x==='string' && x.length>0 && x.length<=200)) throw Error('Invalid host identity');
      lease=sessions.get(session)??{pending:0};
      served=true;
      sessions.set(session,lease);
      lease.pending++;
      const ctx={...current,...snapshot(current),requestId:id,leaseGeneration:lease.generation,clientGeneration:msg.generation,signal:controller.signal,role,agent,task,session,userApproved,changesOnly};
      const queueMs=performance.now()-connected;
      const result=await engine.dispatch(ctx,q);
      if(q.command==='close') sessions.delete(session);
      else {
        const generation=result.restored ? result.generation : ctx.generation;
        if(generation && generation>=(lease.generation??0)) lease.generation=generation;
      }
      socket.end(JSON.stringify({id,result:{...result,protocol:1,...(result.budget?{}:{queueMs})}}));
    } catch(e) { socket.end(JSON.stringify({id,error:e.message})); }
    finally {
      if(lease) { lease.pending--; lease.last=Date.now(); }
      release();
    }
  });
});
// A busy peer must not keep an abandoned encoder alive.
setInterval(()=>{
  if(!engine || closing) return;
  for(const [session,lease] of sessions) if(!lease.pending && Date.now()-lease.last>15000) {
    sessions.delete(session);
    void engine.dispatch({...project,session},{command:'close'}).catch(()=>{});
  }
},5000).unref();
function schedule(){
  if(closing) return;
  clearTimeout(idle);
  if(!pending) idle=setTimeout(stop,!served || sessions.size ? 15000 : 25);
}
async function stop() {
  if(closing) return;
  closing=true;
  if(!pending) await finish();
}
async function finish(){
  if(finishing) return;
  finishing=true;
  await engine?.close();
  if(!windows) fs.rmSync(owner,{force:true});
  server.close(()=>process.exit(0));
}
async function start(){
  probe();
  const {openEngine}=await import('./engine.mjs');
  if(!windows && fs.lstatSync(project.socket,{throwIfNoEntry:false})){
    // SQLite releases this mutex even when killed between bind and
    // publication of owner.json. PID metadata alone cannot prove liveness.
    const lock=join(project.dir,'startup.sqlite');
    checkPath(lock);
    const mutex=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(lock);
    try {
      mutex.exec('PRAGMA busy_timeout=1000; BEGIN IMMEDIATE');
      const original=fs.lstatSync(project.socket,{throwIfNoEntry:false});
      if(original) {
        if(!original.isSocket()||original.uid!==process.getuid()) throw Error('Unsafe IPC path');
        const refused=await new Promise(resolve=>{
          const connection=net.createConnection(project.socket);
          connection.setTimeout(800,()=>{connection.destroy();resolve(false);});
          connection.once('connect',()=>{connection.destroy();resolve(false);});
          connection.once('error',e=>resolve(e.code==='ECONNREFUSED'));
        });
        if(!refused || fs.lstatSync(project.socket,{throwIfNoEntry:false})?.ino!==original.ino) return;
        fs.unlinkSync(project.socket);
      }
    } finally { mutex.close(); }
  }
  server.on('error',e=>{ if(e.code!=='EADDRINUSE') console.error('STARTUP:',e.message); process.exit(1); });
  server.listen({path:project.socket,exclusive:true},async()=>{
    try {
      if(!windows) {
        fs.chmodSync(project.socket,0o600);
        atomic(owner,{pid:process.pid,ino:fs.lstatSync(project.socket).ino});
      }
      engine=openEngine(project);
      process.on('SIGTERM',stop);
      schedule();
    } catch(e){ console.error('STARTUP:',e.message); server.close(); process.exitCode=1; }
  });
}
start().catch(e=>{ console.error('STARTUP:',e.message); process.exitCode=1; });
