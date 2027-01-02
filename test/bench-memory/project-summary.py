"""Score held-out co-change recall without rereading source paths or spawning engines."""
import collections
import csv
import json
import math
from pathlib import Path
import random
import statistics
import sys

out=Path('../../projects')
candidate=int(sys.argv[1]) if len(sys.argv)>1 else 0
assert candidate in range(0,101,10)
prefix=f'repeat-{candidate}-' if candidate else ''
read=lambda p:json.loads(p.read_text())
plan=read(out/'plan.json')
names=plan['engines']
metrics=['hit1','hit5','recall5','mrr9']
resources=['cpuMs','durationMs','peakBytes','memoryMiBSeconds','buildMs','p50Ms','p95Ms']
raw=[]
summary=[]
pairs=[]
repeats=10000

def save(label,values):
    with (out/(prefix+label)).open('w') as stream:
        writer=csv.DictWriter(stream,fieldnames=list(dict.fromkeys(k for row in values for k in row)))
        writer.writeheader()
        writer.writerows(values)
def evaluate(repo,name,meta,responses,process):
    group=[]
    assert len(meta['held'])==len(responses)
    for row,hits in zip(meta['held'],responses,strict=True):
        targets=set(row['targets'])
        known=set(row['reachable'])
        assert known==targets.intersection(meta['recency'])
        ids=[p for p in hits if p!=row['anchor']][:9]
        assert set(ids)<=set(meta['recency']) and len(set(ids))==len(ids)
        first=next((i+1 for i,p in enumerate(ids) if p in targets),0)
        group.append(dict(repo=repo,engine=name,commit=row['commit'],reachable=len(known),targets=len(targets),
                          hit1=int(first==1),hit5=int(0<first<=5),recall5=len(set(ids[:5])&targets)/len(targets),
                          mrr9=1/first if first else 0))
    raw.extend(group)
    totals={k:statistics.mean(row[k] for row in group) for k in metrics}
    return dict(repo=repo,engine=name,n=len(group),reachable=sum(bool(row['reachable']) for row in group),
                hits=sum(row['hit5'] for row in group),**totals,**process)
for i,repo in enumerate(plan['repositoryHeads']):
    meta=read(out/f'{repo}.json')
    summary.append(evaluate(repo,'recency',meta,[meta['recency']]*meta['questions'],{}))
    signature=None
    for name in names:
        attempt=i+(candidate if name.startswith('new-') else 0)
        folder=out/'runs'/f'{name}-{attempt}'
        records=[json.loads(line) for line in (folder/'rows.jsonl').read_text().splitlines()]
        p=read(folder/'process.json')
        assert p['status']==0 and p['engine']==name and p['attempt']==attempt
        if signature is None:
            signature=p['payloadSha']
        assert signature==p['payloadSha'] and records[0]['indexed']==meta['size']
        queries=[r for r in records if r['op']=='query']
        times=sorted(r['ms'] for r in queries)
        measure={k:p[k] for k in resources[:4]}
        measure.update(buildMs=records[0]['ms'],p50Ms=times[math.ceil(.5*len(times))-1],
                       p95Ms=times[math.ceil(.95*len(times))-1])
        summary.append(evaluate(repo,name,meta,[q['ids'] for q in queries],measure))
for engine in names+['recency']:
    samples=[r for r in summary if r['engine']==engine and r['repo']!='all']
    combined=dict(repo='all',engine=engine)
    for key in ('n','reachable','hits'):
        combined[key]=sum(x[key] for x in samples)
    for key in metrics:
        combined[key]=sum(x[key]*x['n'] for x in samples)/combined['n']
    if engine!='recency':
        for key in resources:
            combined[key]=statistics.mean(x[key] for x in samples)
    summary.append(combined)
for left,right in [('v15-basic','new-basic'),('v15-local','new-local'),('R','new-basic'),('Q0','new-basic'),
                   ('Q1','new-local'),('recency','new-basic'),('recency','new-local')]:
    a=[r for r in summary if r['repo']!='all' and r['engine']==left]
    b=[r for r in summary if r['repo']!='all' and r['engine']==right]
    assert len(a)==len(b)==4 and all(l['repo']==r['repo'] for l,r in zip(a,b))
    for key in metrics+(['cpuMs'] if left!='recency' and not candidate else []):
        def difference(indices):
            if key=='cpuMs':
                return sum(b[i][key] for i in indices)/sum(a[i][key] for i in indices)
            return sum((b[i][key]-a[i][key])*a[i]['n'] for i in indices)/sum(a[i]['n'] for i in indices)
        rng=random.Random(20261231)
        values=sorted(difference(rng.choices(range(4),k=4)) for _ in range(repeats))
        pairs.append(dict(baseline=left,engine=right,key=key,unit='ratio' if key=='cpuMs' else 'delta',
                          projects=4,resamples=repeats,estimate=difference(range(4)),lo=values[249],hi=values[9749]))
save('graded.csv',raw)
save('summary.csv',summary)
save('intervals.csv',pairs)
print(json.dumps([r for r in summary if r['repo']=='all'],indent=2))
