"""Paired Basic startup diagnostic on the frozen mixed workload. No gold fields."""
import hashlib
import itertools
import json
import os
from pathlib import Path
import resource
import subprocess
import sys
import tempfile
import time
from statistics import median,mean
import random

lab,out=map(lambda p:Path(p).resolve(),sys.argv[1:3])
source=lab/'source'
search=lab/'OrcaPod-Memory-Research-v1.5.0/OrcaPod-Search'
script=Path(__file__).with_name('experiment.mjs')
read=lambda p:json.loads(p.read_bytes())
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
docs=read(search/'corpus.json')
questions=read(search/'test.json')
qs=[dict(q=q['q']) for q in questions[:80]+questions[:20]]
assert len(qs)==100
arms=('legacy','single','batch')
orders=[arms,arms[::-1],('batch','legacy','single'),('single','legacy','batch'),('legacy','batch','single')]
out.mkdir()
protocol=dict(fixed=dict(corpus=sha(search/'corpus.json'),questions=sha(search/'test.json'),
              driver=sha(script),harness=sha(Path(__file__))),orders=orders,documents=len(docs),reads=100,
              adds=10,edits=5,deletions=2,batchLimit=40,bootstrap=10000,
              outcomes=['full startup time and CPU','session wall and CPU','same ranked lists for publication modes'])
(out/'protocol.json').write_text(json.dumps(protocol,indent=2))
all_runs={}
def one(repeat,name):
    folder=out/f'{repeat}-{name}'
    folder.mkdir()
    mode='v15-basic' if name=='legacy' else 'new-basic'
    data=json.dumps(dict(docs=docs,questions=qs,mixed=True,batch=name=='batch',client='native')).encode()
    with tempfile.TemporaryDirectory(dir=out) as home:
        env=dict(HOME=home,TMPDIR=home,XDG_CACHE_HOME=home,PATH=os.environ['PATH'],
                 ORCA_SESSION_ID='trial',LANG='en_US.UTF-8')
        with (folder/'rows.jsonl').open('x') as raw,(folder/'errors.txt').open('x') as err:
            t=time.perf_counter()
            prior=resource.getrusage(resource.RUSAGE_CHILDREN)
            p=subprocess.run(['node',script,mode,lab/'bench',source],cwd=home,env=env,input=data,
                             stdout=raw,stderr=err,timeout=450)
            after=resource.getrusage(resource.RUSAGE_CHILDREN)
            wall=1000*(time.perf_counter()-t)
            cpu=1000*(after.ru_utime+after.ru_stime-prior.ru_utime-prior.ru_stime)
            p.check_returncode()
    rows=list(map(json.loads,(folder/'rows.jsonl').read_text().splitlines()))
    queries=[s for s in rows if s['op']=='query']
    assert len(queries)==100 and rows[0]['indexed']==len(docs)
    assert all(not s.get('diagnostics',{}).get('encoded') for s in rows)
    assert all(not s.get('diagnostics',{}).get('partial') for s in queries)
    metrics=dict(arm=name,repeat=repeat,cpuMs=cpu,wallMs=wall,buildMs=rows[0]['ms'],
        incomplete=sum(bool(r.get('incomplete')) for r in queries),withhold=sum(bool(r.get('withhold')) for r in queries),
        buildDriverCpuMs=rows[0]['driverCpuMs'],readMedian=median(s['ms'] for s in queries),
        readP95=sorted(s['ms'] for s in queries)[94],traceHash=sha(folder/'rows.jsonl'))
    (folder/'process.json').write_text(json.dumps(metrics))
    print(name,repeat,round(wall),round(cpu),round(metrics['buildMs']),flush=True)
    return metrics,[r['ids'] for r in queries],[(r.get('incomplete'),r.get('withhold')) for r in queries]

for j,order in enumerate(orders):
    for name in order:
        all_runs[name,j]=one(j,name)
fields=['wallMs','cpuMs','buildMs','readMedian','readP95']
means={name:{k:mean(all_runs[name,i][0][k] for i in range(5)) for k in fields} for name in arms}
rng=random.Random(584)
samples=[rng.choices(range(5),k=5) for _ in range(10000)]
def bound(metric,baseline):
    p=[all_runs['batch',i][0][metric] for i in range(5)]
    b=[all_runs[baseline,i][0][metric] for i in range(5)]
    dist=sorted(sum(p[j] for j in sample)/sum(b[j] for j in sample) for sample in samples)
    return dict(metric=metric,baseline=baseline,ratio=sum(p)/sum(b),low=dist[249],high=dist[9749])
same=sum(x==y for i in range(5) for x,y in zip(all_runs['batch',i][1],all_runs['single',i][1]))
same5=sum(x[:5]==y[:5] for i in range(5) for x,y in zip(all_runs['batch',i][1],all_runs['single',i][1]))
flags=sum(x==y for i in range(5) for x,y in zip(all_runs['batch',i][2],all_runs['single',i][2]))
summary=dict(matchedFlags=flags,matchedTop10=same,matchedTop5=same5,total=500,means=means,
            intervals=[bound(k,b) for k,b in itertools.product(fields,['legacy','single'])])
(out/'summary.json').write_text(json.dumps(summary,indent=2))
