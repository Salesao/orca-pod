import {readFileSync,writeFileSync,existsSync,readdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';
const lab=process.cwd();
const archive=resolve(lab,'../OrcaPod-Memory-Research-v1.5.0/OrcaPod-Search');
const out=resolve(lab,'../../bench');
const read=f=>JSON.parse(readFileSync(f,'utf8'));
const lines=f=>readFileSync(f,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
const save=(name,data)=>writeFileSync(join(out,name),JSON.stringify(data,null,2)+'\n');
const fixed=read(join(out,'frozen.json'));
assert(!fixed.participants.includes('new-off')); // supplementary post-lock ablation
const {grade,avg,quantile}=await import(join(archive,'metrics.mjs'));
const csv=(name,rows)=>{
  const fields=[...new Set(rows.flatMap(r=>Object.keys(r)))];
  writeFileSync(join(out,name),fields.join(',')+'\n'+rows.map(r=>fields.map(k=>JSON.stringify(r[k]??null)).join(',')).join('\n')+'\n');
};
const judge=(lo,gate)=>!gate?'blocked-by-integrity':lo>0?'superior':lo>-.02?'compatible':'not-demonstrated';
function paired(a,b,key,ratio=false){
  const groups=new Map();
  assert.equal(a.length,b.length);
  for(const [i,row] of a.entries()){
    const x=row[key], y=b[i][key];
    assert.equal(row.group,b[i].group);
    if(!Number.isFinite(x)||!Number.isFinite(y)) continue;
    const s=groups.get(row.group)??[0,0,0];
    s[0]+=x; s[1]+=y; s[2]++; groups.set(row.group,s);
  }
  const n=groups.size;
  if(!n) return null;
  let seed=28121987;
  const pool=[...groups.values()];
  const observations=pool.reduce((a,x)=>a+x[2],0);
  const mean=key=>pool.reduce((a,x)=>a+x[key],0)/observations;
  const sample=[];
  for(let trial=0;trial<10000;trial++){
    let left=0,right=0,count=0;
    for(let i=0;i<n;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const item=pool[Math.floor(seed*n/4294967296)];
      left+=item[0];right+=item[1];count+=item[2];
    }
    sample.push(ratio?right/left:(right-left)/count);
  }
  const lo=quantile(sample,.025),hi=quantile(sample,.975);
  return {key,n:observations,groups:n,baseline:mean(0),candidate:mean(1),kind:ratio?'ratio':'delta',
    estimate:ratio?mean(1)/mean(0):mean(1)-mean(0),lo,hi,
    diagnostic:ratio?(hi<=.8?'within-numerical-target':'no-demonstration'):judge(lo,true)};
}
// Test the decision rule on a deliberately unstable example and on an integrity veto.
const make=values=>values.map((outcome,group)=>({group,outcome}));
const wide=paired(make([1,0]),make([0,1]),'outcome');
assert.equal(wide.lo,-1);assert.equal(wide.hi,1);
assert.equal(judge(.7,false),'blocked-by-integrity');
save('inference-controls.json',{wide,integrityVeto:judge(.7,false),resamples:10000});
const summary=[],contrasts=[],processes=[],events=[],resources=[];
const runDirs=readdirSync(join(out,'runs')).sort();
const successful=new Map();
function timing(rows){
  const q=rows.filter(x=>x.op==='query');
  return {queries:q.length,p50ms:quantile(q.map(x=>x.ms),.5),p95ms:quantile(q.map(x=>x.ms),.95),firstMs:q[0]?.ms,
    buildMs:rows[0]?.ms,driverQueryCpuMs:q.reduce((a,x)=>a+x.driverCpuMs,0),
    queryEncodes:q.reduce((a,x)=>a+(x.diagnostics?.encoded||0),0),cache:q.filter(x=>x.diagnostics?.cache).length,
    incomplete:q.filter(x=>x.incomplete).length,withheld:q.filter(x=>x.withhold).length,
    unexpectedFallback:q.filter(x=>x.diagnostics?.mode==='basic' && x.diagnostics?.selection==='local' && !x.diagnostics.skipped && !x.diagnostics.cache).length};
}
for(const dir of runDirs){
  const path=join(out,'runs',dir);
  if(!existsSync(join(path,'process.json')))continue;
  const p=read(join(path,'process.json'));
  const r=lines(join(path,'rows.jsonl'));
  const external=['R','Q0','Q1'].includes(p.engine);
  const times=timing(r);
  if(p.engine==='new-off'){
    assert.equal(times.queryEncodes,0);
    times.forcedBasic=times.unexpectedFallback;
    times.unexpectedFallback=0;
  }
  const trace=external&&existsSync(join(path,'python.jsonl'))?lines(join(path,'python.jsonl')):[];
  if(external)times.queryEncodes=trace.reduce((a,x)=>a+(x.op==='search'?x.embedded:0),0);
  const disk=r.find(x=>x.op==='disk');
  const bytes=disk?(external?Math.max(...r.map(x=>x.indexBytes??0)):disk.storage+disk.sourceAndIndex-disk.before):null;
  const group={...p,...times,derivedBytes:bytes};
  processes.push(group);
  if(p.status!==0) continue;
  const key=p.engine+'-'+p.split;
  if(!successful.has(key))successful.set(key,[]);
  successful.get(key).push({...group,path});
  const externalTrace=trace.filter(x=>['start','search','update'].includes(x.op));
  let j=0;
  for(const x of r){
    if(x.op==='disk')continue;
    const diag=x.diagnostics??{};
    const py=externalTrace[j++];
    events.push({run:dir,participant:p.engine,split:p.split,attempt:p.attempt,op:x.op,order:x.sequence,key:x.key,ms:x.ms,
      clientCpuMs:x.driverCpuMs,mode:diag.mode??p.engine,reason:diag.reason,encoded:diag.encoded??py?.embedded,cache:diag.cache,
      workerCpuMs:py?.pythonCpuMs,pythonMs:py?.pythonMs,vectorHits:py?.counts?.vector,pythonIpcMs:py?.ipcMs,
      bytes:x.responseBytes,incomplete:x.incomplete,queueMs:diag.queueMs,computeMs:diag.computeMs,
      tokens:x.budget?.charged,tokenUnit:x.budget?.method});
  }
}
csv('process.csv',processes);
writeFileSync(join(out,'events.jsonl'),events.map(x=>JSON.stringify(x)).join('\n')+'\n');
const modes=[...fixed.participants,'new-off'];
const quality=[];
const followup=[];
for(const split of ['test','pilot','closed','dev','cli']){
  const synthetic=split==='pilot'||split==='closed';
  const qs=read(synthetic?join(lab,'stories/oracle/'+split+'.json'):join(archive,split==='dev'?'dev.json':'test.json'));
  const corpus=read(synthetic?join(lab,'stories',split,'corpus.json'):join(archive,'corpus.json'));
  const docs=new Map(corpus.map(doc=>[doc.id,doc.text]));
  const results=new Map();
  let sha;
  for(const engine of modes){
    const runs=successful.get(engine+'-'+split);
    if(!runs)continue;
    const p=runs.find(x=>x.attempt===10)??runs[0];
    for(const trial of runs.filter(x=>x.attempt>=30)){
      assert.equal(trial.payloadSha,p.payloadSha);
      const measured=lines(join(trial.path,'rows.jsonl')).filter(x=>x.op==='query');
      assert.equal(measured.length,qs.length);
      const graded=measured.map(({key,ids})=>({...grade(qs[key],ids),kind:qs[key].kind}));
      for(const kind of ['all',...new Set(graded.map(x=>x.kind))]){
        const rows=graded.filter(x=>kind==='all'||x.kind===kind);
        const metrics=['hit1','hit5','all5','ndcg5','mrr10','nonempty'];
        followup.push({engine,split,kind,attempt:trial.attempt,queries:rows.length,
          graded:rows.filter(x=>Number.isFinite(x.hit5)).length,
          ...Object.fromEntries(metrics.map(k=>[k,avg(rows.map(x=>x[k]).filter(Number.isFinite))]))});
      }
    }
    sha??=p.payloadSha;
    assert.equal(sha,p.payloadSha);
    const rows=lines(join(p.path,'rows.jsonl')).filter(x=>x.op==='query');
    assert.equal(rows.length,qs.length);
    const graded=rows.map(({key,ids,ms,diagnostics,incomplete,withhold})=>{
      const item=qs[key];
      assert(ids.length<=10&&ids.every(id=>docs.has(id))&&ids.length===new Set(ids).size);
      const metric=grade(item,ids);
      if(item.retired&&!item.gold.includes(item.current)) delete metric.stale5;
      if(item.gold.length){
        metric.hit8=Number(ids.slice(0,8).some(id=>item.gold.includes(id)));
        for(const n of [512,1024,2048]){
          const shown=[];
          for(const id of ids){
            const packet=[...shown,{id,text:docs.get(id)}];
            if(Buffer.byteLength(JSON.stringify(packet))>n)break;
            shown.push(packet.at(-1));
          }
          metric['envelope'+n]=Number(item.gold.every(id=>shown.some(x=>x.id===id)));
        }
        if(item.retired && item.gold.includes(item.current))for(const n of [5,8]){
          const top=ids.slice(0,n);
          metric['both'+n]=Number(top.includes(item.retired)&&top.includes(item.current));
        }
      }
      return {id:item.id,kind:item.kind,group:item.group,ms,...metric};
    });
    results.set(engine,graded);
    const keys=[...fixed.principal,...fixed.secondary,'stale5','both5','both8'];
    const values=Object.fromEntries(keys.flatMap(k=>{
      const list=graded.map(r=>r[k]).filter(Number.isFinite);
      return [[k,avg(list)],[k+'N',list.length]];
    }));
    summary.push({engine,split,...values});
    quality.push(...graded.map(x=>({engine,split,...x})));
    for(const kind of new Set(graded.map(x=>x.kind))){
      const part=graded.filter(x=>x.kind===kind);
      summary.push({engine,split:split+'-'+kind,...Object.fromEntries(keys.flatMap(k=>{
        const list=part.map(r=>r[k]).filter(Number.isFinite);
        return [[k,avg(list)],[k+'N',list.length]];
      }))});
    }
  }
  for(const [a,b] of [['v15-basic','new-basic'],['v15-local','new-local'],['R','new-basic'],['Q0','new-basic'],['Q1','new-local'],['new-always','new-local'],['new-off','new-local']]){
    if(!results.has(a)||!results.has(b))continue;
    for(const metric of fixed.principal){
      const contrast=paired(results.get(a),results.get(b),metric);
      if(contrast)contrasts.push({split,baselineEngine:a,engine:b,...contrast});
    }
  }
}
csv('quality.csv',summary);
if(followup.length)csv('regression.csv',followup);
csv('graded.csv',quality);
const good=new Map();
for(const name of modes){
  const runs=successful.get(name+'-mixed')?.filter(x=>x.attempt>=10&&x.attempt<=14)??[];
  if(!runs.length)continue;
  runs.sort((a,b)=>a.attempt-b.attempt);
  const grouped=[];
  for(const trial of runs){
    assert.equal(trial.queries,100);
    const all=lines(join(trial.path,'rows.jsonl'));
    const count=k=>all.filter(x=>x.op===k).length;
    assert(count('edit')===5&&count('delete')===2&&count('add')===10&&count('sync')===1);
    grouped.push({...trial,group:trial.attempt});
  }
  if(grouped.length===5&&grouped.every(x=>!x.unexpectedFallback))good.set(name,grouped);
  const means=Object.fromEntries(['cpuMs','durationMs','peakBytes','memoryMiBSeconds','derivedBytes','sampledReadBytes',
    'sampledWriteBytes','firstMs','p50ms','p95ms','buildMs','queryEncodes','cache','unexpectedFallback']
    .map(k=>[k,avg(grouped.map(x=>x[k]).filter(Number.isFinite))]));
  resources.push({engine:name,completed:grouped.length,...means});
}
for(const [a,b] of [['v15-basic','new-basic'],['v15-local','new-local'],['R','new-basic'],['Q0','new-basic'],['Q1','new-local']]){
  if(good.has(a)&&good.has(b)){
    for(const key of ['cpuMs','durationMs','peakBytes','p95ms','derivedBytes']){
      contrasts.push({split:'mixed',baselineEngine:a,engine:b,...paired(good.get(a),good.get(b),key,true)});
    }
  }
}
const sensitivity=[];
for(const name of ['new-basic','new-local','new-always']){
  for(const split of ['test','mixed']){
    const rows=successful.get(name+'-'+split)??[];
    for(const run of rows.filter(x=>x.attempt>=20)){
      const original=rows.find(x=>x.attempt===run.attempt-10);
      if(!original)continue;
      assert.equal(original.payloadSha,run.payloadSha);
      const q=run=>lines(join(run.path,'rows.jsonl')).filter(x=>x.op==='query');
      const [a,b]=[q(original),q(run)];
      assert.equal(a.length,b.length);
      const oracle=read(join(archive,'test.json'));
      const quality=rows=>avg(rows.map((x,i)=>grade(oracle[split==='mixed'?i%80:i],x.ids).hit5).filter(Number.isFinite));
      sensitivity.push({name,split,attempt:run.attempt,queries:a.length,cpuMs:run.cpuMs,peakBytes:run.peakBytes,
        elapsedMs:run.durationMs,originalHit5:quality(a),actualHit5:quality(b),actualEncodes:run.queryEncodes,
        changedTop1:a.filter((r,i)=>r.ids[0]!==b[i].ids[0]).length,
        changedOrder:a.filter((r,i)=>JSON.stringify(r.ids)!==JSON.stringify(b[i].ids)).length});
    }
  }
}
csv('recheck.csv',sensitivity);
csv('mixed.csv',resources);
csv('intervals.csv',contrasts);
save('comparison.json',{summary:summary.filter(x=>!x.split.includes('-')),resources,contrasts});
console.log(JSON.stringify({processes:processes.length,events:events.length,graded:quality.length,comparisons:contrasts.length}));
