import {fork} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {checkVector} from '../memory-vectors.mjs';

export const hash = value => createHash('sha256').update(value).digest('hex');
export const keyFor = values => hash(JSON.stringify(values));
export class ByteCache {
  #items = new Map();
  bytes = 0;
  clear() { this.#items.clear(); this.bytes = 0; }
  resize(limit) {
    this.limit = limit;
    while (this.bytes > limit) this.drop(this.#items.keys().next().value);
  }
  drop(key) {
    const item = this.#items.get(key);
    if (item) { this.bytes -= item.size; this.#items.delete(key); }
  }
  set(key, value) {
    const size = key.length*2 + (value.byteLength ?? JSON.stringify(value).length*2) + 128;
    if (size > this.limit) return;
    this.drop(key);
    this.#items.set(key,{size, value});
    this.bytes += size;
    this.resize(this.limit);
  }
  get(key) {
    const item = this.#items.get(key);
    if (item) {
      this.#items.delete(key);
      this.#items.set(key,item);
      return item.value;
    }
  }
}

const pools = new Map();
const sessionKey = ctx => keyFor([ctx.projectId,ctx.session]);
const failed = message => new Error(message);
const abort = () => failed('E5 request cancelled');
const timeout = () => failed('E5 request deadline exceeded');

class Queue {
  child;
  backlog = [];
  active = false;
  closed = false;
  priorityRun = 0;
  queries = new ByteCache();
  retries = [];
  counters = {loads:0,unloads:0,queries:0,documents:0,hits:0,failures:0,cancellations:0};
  clear() { this.queries.clear(); }

  encode(text,kind,ctx,profile,limits,diagnostics,expires) {
    if (this.closed || ctx.signal?.aborted) return Promise.reject(abort());
    if (this.backlog.length >= limits.queue) return Promise.reject(failed('E5 queue full'));
    const id = randomUUID();
    const queued = performance.now();
    const deadline = Math.min(queued+limits.waitMs, expires ?? Infinity);
    if (deadline <= queued) return Promise.reject(timeout());
    return new Promise((resolve,reject) => {
      const job = {id, text, kind, ctx, profile, limits, diagnostics, resolve, reject, queued, deadline};
      const fail = err => {
        const pos = this.backlog.indexOf(job);
        if (pos >= 0) this.backlog.splice(pos,1);
        job.cancelled = true;
        this.counters.cancellations++;
        job.cleanup();
        reject(err);
      };
      const timer = setTimeout(()=>fail(timeout()),deadline-queued);
      const cancel = () => fail(abort());
      ctx.signal?.addEventListener('abort',cancel,{once:true});
      job.cleanup = () => {
        clearTimeout(timer);
        ctx.signal?.removeEventListener('abort',cancel);
      };
      this.backlog.push(job);
      this.drain();
    });
  }

  // At most four consecutive interactive jobs while work is waiting.
  async drain() {
    if (this.active) return;
    this.active = true;
    clearTimeout(this.idle);
    while (!this.closed && this.backlog.length) {
      let i = this.backlog.findIndex(j=>j.kind === (this.priorityRun < 4 ? 'query' : 'document'));
      const [job] = this.backlog.splice(Math.max(i,0),1);
      const {diagnostics:d,limits,kind} = job;
      this.priorityRun = kind === 'query' ? this.priorityRun+1 : 0;
      const start = performance.now();
      d.queueMs = (d.queueMs ?? 0) + start-job.queued;
      try {
        if (start >= job.deadline) throw timeout();
        job.ctx.check?.();
        const result = await this.execute(job);
        if (!job.cancelled) job.resolve(result);
      } catch (e) {
        this.counters.failures++;
        job.reject(e);
      } finally {
        job.cleanup();
        d.computeMs = (d.computeMs ?? 0) + performance.now()-start;
        d.session = {...this.counters};
        this.idleMs = limits.idleMs;
      }
    }
    this.active = false;
    if (!this.closed) {
      this.idle = setTimeout(()=>{ if (!this.active) this.stop(); },this.idleMs);
      this.idle.unref();
    }
  }

  async execute(job) {
    const {ctx,profile,kind,text,limits,diagnostics:d} = job;
    this.queries.resize(limits.cacheMiB*262144);
    const key = keyFor([ctx.generation,ctx.treeId,ctx.snapshot,ctx.role,ctx.changesOnly,profile.space,profile.assets,text]);
    if (kind === 'query') {
      const value = this.queries.get(key);
      if (value) {
        this.counters.hits++;
        d.queryCache = true;
        return value;
      }
    }
    const identity = profile.space + ':' + profile.assets + ':' + limits.ramMiB;
    if (this.child && this.identity !== identity) await this.stop();
    if (this.stopping) await this.stopping;
    if (this.closed || job.cancelled) throw abort();
    if (!this.child) {
      this.retries = this.retries.filter(time=>Date.now()-time < 30000);
      if (this.retries.length >= 2) throw failed('E5 restart budget exhausted');
      const child = this.child = fork(new URL('./search-worker.mjs',import.meta.url),[],{
        cwd:profile.directory,stdio:['ignore','ignore','ignore','ipc'], execArgv:[],serialization:'advanced'
      });
      this.identity = identity;
      this.started = performance.now();
      this.counters.loads++;
      child.on('error',()=>this.inFlight?.reject(failed('E5 process unavailable')));
      child.on('message',message => {
        if (this.child !== child || this.inFlight?.id !== message.id) return;
        if (message.error) this.inFlight.reject(failed(message.error));
        else this.inFlight.resolve(message);
      });
      this.exit = new Promise(resolve=>child.once('exit',()=>{
        if (this.child === child) {
          this.child = null;
          this.inFlight?.reject(failed('E5 process exited'));
          this.counters.unloads++;
          if (!this.stopping) this.retries.push(Date.now());
        }
        resolve();
      }));
      try {
        await this.send(job,'open');
        d.startupMs = performance.now()-this.started;
      } catch (e) {
        this.retries.push(Date.now());
        await this.stop(true);
        throw e;
      }
    }
    if (this.closed || job.cancelled) throw abort();
    ctx.check?.();
    this.counters[kind === 'query' ? 'queries':'documents']++;
    d.encoded++;
    let result;
    try { result = await this.send(job,kind,text); }
    catch (e) {
      if (!/tokenizer limit/.test(e.message)) await this.stop(true);
      throw e;
    }
    ctx.check?.();
    if (job.cancelled || this.closed) throw abort();
    d.maxE5Tokens = result.tokens;
    d.rssMiB = result.rss/1048576;
    d.workerCPU = result.cpu;
    const value = checkVector(result.vector,384);
    if (kind === 'query') this.queries.set(key,value);
    return value;
  }

  send(job,kind,text) {
    const id = job.id + '/' + kind;
    return new Promise((resolve,reject)=>{
      this.inFlight = {id,resolve,reject};
      const timer = setTimeout(()=>reject(timeout()),Math.max(1,job.deadline-performance.now()));
      this.inFlight.timer = timer;
      this.child.send({id, kind, device:job.profile.device, ramMiB:job.limits.ramMiB, text},
        error=>{ if (error) reject(failed('E5 communication failed')); });
    }).finally(()=>{
      if (this.inFlight?.id === id) { clearTimeout(this.inFlight.timer); this.inFlight = null; }
    });
  }

  stop(force = false) {
    clearTimeout(this.idle);
    if (this.stopping || !this.child) return this.stopping;
    const child = this.child;
    const forceStop = () => child.kill('SIGKILL');
    const timer = setTimeout(forceStop,2000);
    this.stopping = this.exit.finally(()=>{ clearTimeout(timer); this.stopping = null; });
    if (force || !child.connected) forceStop();
    else child.send({id:randomUUID(),kind:'close'},error=>{ if (error) forceStop(); });
    return this.stopping;
  }

  async close() {
    this.closed = true;
    for (const job of this.backlog.splice(0)) { job.cleanup(); job.reject(abort()); }
    this.clear();
    await this.stop(this.active);
  }
}

export function encoder(ctx) {
  const key = sessionKey(ctx);
  if (!pools.has(key)) pools.set(key,new Queue());
  return pools.get(key);
}
export function clearQueries() {
  for (const queue of pools.values()) queue.clear();
}
export async function closeSearch(ctx) {
  const key = ctx && sessionKey(ctx);
  await Promise.all([...pools].filter(([id])=>!key || key===id).map(async ([id,queue])=>{
    await queue.close();
    if (pools.get(id)===queue) pools.delete(id);
  }));
}
