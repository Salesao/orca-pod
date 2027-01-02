"""Paired, nested F09 accounting over complete series. Judge runs offline after collection."""
import csv
from collections import Counter
import hashlib
from pathlib import Path
import math
import json
import random
import resource
import statistics
import subprocess
import sys
import time

root=Path(sys.argv[1]).resolve()
src=Path(__file__).resolve().parent
directory=root/'main'
read=lambda p: json.loads(p.read_bytes())
records=lambda p: [json.loads(v) for v in p.read_text().splitlines()]
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
protocol=read(directory/'protocol.json')
arms=protocol['orders'][0]
assert len(arms)==len(set(arms))==10
assert all(sorted(seq)==sorted(arms) for seq in protocol['orders'])
assert len(protocol['orders'])==3 and protocol['size']==100
for name,digest in protocol['scripts'].items():
    if name not in ('adapter.mjs','worker.py'):
        assert sha(src/name)==digest,name
assert sha(root/'inputs/work/main.json')==protocol['work']
def save(name,obj):
    (root/name).write_text(json.dumps(obj,indent=2,allow_nan=False)+'\n')

def table(name,rows):
    with (root/name).open('w',newline='') as f:
        writer=csv.DictWriter(f,fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)

def grade():
    before=resource.getrusage(resource.RUSAGE_CHILDREN)
    t=time.monotonic()
    proc=subprocess.run(['node',src/'judge.mjs',root,'main','main'],capture_output=True,check=True)
    wall=(time.monotonic()-t)*1000
    after=resource.getrusage(resource.RUSAGE_CHILDREN)
    data=list(map(json.loads,proc.stdout.splitlines()))
    assert len(data)==3000
    (root/'verdicts.jsonl').write_bytes(proc.stdout)
    save('judge.json',dict(cpuMs=1000*(after.ru_utime+after.ru_stime-before.ru_utime-before.ru_stime),
         wallMs=wall,tokens=0,paidCalls=0,rows=len(data),f2p=sum(r['f2p'] for r in data),
         p2p=sum(r['p2p'] for r in data),hash=sha(root/'verdicts.jsonl')))
    return {(r['arm'],r['seq'],r['id']):r for r in data}

def pct(xs,p):
    return sorted(xs)[math.ceil(len(xs)*p)-1]

def ratio(x,y):
    return x/y if y else None

def analyze(path,judgments):
    proc=read(path/'process.json')
    name,seq=proc['name'],proc['seq']
    rows=records(path/'rows.jsonl')
    samples=records(path/'samples.jsonl')
    assert proc['returncode']==0 and proc['size']==100 and rows[-1]['op']=='finished'
    assert proc['sampledCpuMs']>0 and proc['waitedCpuMs']>0
    ops=Counter(r['op'] for r in rows)
    current=name.startswith(('new-','migrate-'))
    external=name in ('Q0','Q1','R')
    assert ops['edit']==ops['read']==100 and ops['write']==(0 if name=='code' else 10)
    assert ops['maintenance']==(10 if current else 0)
    assert ops['migration']==ops['legacyPreparation']==int(name.startswith('migrate-'))
    assert ops['build']==int(not name.startswith('migrate-') and name!='code')
    assert all(r['verified'] for r in rows if r['op']=='maintenance')
    assert not name.endswith('basic') or not any(r.get('encoded') for r in rows)
    reads=[r for r in rows if r['op']=='read']
    assert [r['id'] for r in reads]==list(range(1,101))
    assert all(r['shownBytes']<=protocol['contextBytes'] for r in reads)
    if name.endswith('local'):
        assert all(r.get('actual')=='local' or r['skip'] for r in reads)
    ext=records(path/'python.jsonl') if external else []
    assert sum(r['op']=='search' for r in ext)==(100 if external else 0)
    if name=='Q1':
        assert all(r['embedded']==1 for r in ext if r['op']=='search')
    elif external:
        assert not any(r.get('embedded') for r in ext)
    attempts=[]
    summaries=[]
    calls={}
    for i,r in enumerate(rows):
        if r['op']=='model':
            for c in r['calls']:
                pair=(r['role'],c['id'])
                assert pair not in calls
                assert len(c['promptHash'])==len(c['answerHash'])==64
                assert 0<=c['outputTokens']<=3 and c['inputTokens']>0
                calls[pair]=c
        if r['op']=='edit':
            j=r['id']
            assert j==len(attempts)+1
            phases=['planner','implementer','reviewer','chief']+(['revision'] if r['retried'] else [])
            assert calls['chief',j]['choice']==r['choice']
            retry=(calls['implementer',j]['choice']!=calls['reviewer',j]['choice'] or calls['implementer',j]['choice']=='?')
            assert r['retried']==retry
            inputs=sum(calls[p,j]['inputTokens'] for p in phases)
            outputs=sum(calls[p,j]['outputTokens'] for p in phases)
            g=judgments[name,seq,j] if judgments else {}
            if g:
                assert g['fileHash']==r['fileHash']
                assert g['resolved']==(g['passedF']==g['f2p'] and g['passedP']==g['p2p'])
            attempts.append(dict(arm=name,repeat=seq,id=j,group=(j-1)//10,choice=r['choice'],retry=int(retry),
                input=inputs,output=outputs,tokens=inputs+outputs,
                earlyStops=sum(calls[p,j]['outputTokens']<protocol['tokensPerCall'] for p in phases),
                calls=len(phases),resolved=int(g.get('resolved',False)),
                contextBytes=reads[j-1]['shownBytes'],contextSHA=reads[j-1]['proof'],readMs=reads[j-1]['ms']))
        if r['op']!='horizon': continue
        n=r['n']
        assert len(attempts)==n
        previous=rows[:i+1]
        tally=Counter(s['op'] for s in previous)
        cumulative=lambda op:sum(s.get('ms',0) for s in previous if s['op']==op)
        totals=lambda k:sum(a[k] for a in attempts)
        solved=totals('resolved')
        sample=proc if n==100 else min(samples,key=lambda v:abs(v['at']-r['at']))
        stats=[v for v in previous if v['op']=='model']
        disk=[s['bytes'] for s in previous if 'bytes' in s][-1] if external else r['storageBytes']
        encoding=sum(x.get('encoded') or 0 for x in previous)
        if external:
            encoding=sum(x.get('embedded',0) for x in ext if x.get('ts',math.inf)<=r['at'])
        before=reads[:n]
        latency=[s['ms'] for s in before]
        metrics=dict(arm=name,repeat=seq,n=n,solved=solved,failures=n-solved,calls=totals('calls'),
          retries=totals('retry'),input=totals('input'),output=totals('output'),tokens=totals('tokens'),
          earlyStops=totals('earlyStops'),tokensPlusStop=totals('tokens')+totals('earlyStops'),
          failedTokens=sum(a['tokens'] for a in attempts if not a['resolved']),
          revisionTokens=sum(v['inputTokens']+v['outputTokens'] for (role,_),v in calls.items() if role=='revision'),
          perSuccess=ratio(totals('tokens'),solved),cachedTokens=0,paidCalls=0,localProviderFee=0,
          cpuMs=proc['waitedCpuMs'] if n==100 else sample['sampledCpuMs'],sampledCpuMs=sample['sampledCpuMs'],
          wallMs=proc['wallMs'] if n==100 else r['at']-proc['start'],peakMiB=sample['peak']/1048576,
          mibSeconds=sample['mibSeconds'],ioRead=sample['io'][0],ioWrite=sample['io'][1],disk=disk,
          mlxPeakMiB=max(s['mlxPeakBytes'] for s in stats)/1048576,
          driverCpuMs=r['driverCpuMs'],modelCpuMs=stats[-1]['modelCpuMs'],modelMs=cumulative('model'),
          modelLoadMs=next(s['loadMs'] for s in previous if s['op']=='load'),preparationMs=cumulative('legacyPreparation'),
          buildMs=cumulative('build'),migrationMs=cumulative('migration'),readMs=cumulative('read'),
          readP50=pct(latency,.50),readP95=pct(latency,.95),writeMs=cumulative('write'),
          writes=tally['write'],maintenance=tally['maintenance'],maintenanceMs=cumulative('maintenance'),
          encoderItems=encoding,skip=sum(s['skip'] for s in before),cachedReads=sum(bool(s['cache']) for s in before),
          samplerOffsetMs=abs(sample['at']-r['at']) if n!=100 else 0,harnessCpuMs=proc['harnessCpuMs'] if n==100 else None)
        assert metrics['calls']==len(calls)==4*n+metrics['retries']
        assert metrics['tokens']==sum(v['inputTokens']+v['outputTokens'] for v in calls.values())
        summaries.append(metrics)
    assert [r['n'] for r in summaries]==[1,*range(10,101,10)]
    return attempts,summaries

if '--check' in sys.argv:
    for folder in sorted(directory.iterdir()):
        if (folder/'process.json').is_file():
            attempts,windows=analyze(folder,None)
            print(folder.name,len(attempts),windows[-1]['tokens'])
    sys.exit(0)

def aggregate(trials):
    a=trials[0]
    assert len(trials)==3 and len({v['repeat'] for v in trials})==3
    total=lambda key:sum(v[key] for v in trials)
    solved=total('solved')
    return dict(arm=a['arm'],n=a['n'],denominator=3*a['n'],solved=solved,failures=total('failures'),
        tokens=total('tokens'),input=total('input'),output=total('output'),unsuccessfulTokens=total('failedTokens'),
        roleCalls=total('calls'),retries=total('retries'),revisionTokens=total('revisionTokens'),
        tokensPerSuccess=ratio(total('tokens'),solved),
        earlyStops=total('earlyStops'),perSuccessPlusStop=ratio(total('tokensPlusStop'),solved),
        cpuMs=total('cpuMs'),cpuPerSuccess=ratio(total('cpuMs'),solved),
        wallMs=total('wallMs'),wallPerSuccess=ratio(total('wallMs'),solved),
        peakMiB=max(v['peakMiB'] for v in trials),mibSeconds=total('mibSeconds'),
        readBytes=total('ioRead'),writeBytes=total('ioWrite'),disk=max(v['disk'] for v in trials),
        readMs=total('readMs'),buildMs=total('buildMs'),legacyMs=total('preparationMs'),
        migrationMs=total('migrationMs'),writes=total('writes'),writeMs=total('writeMs'),
        maintenance=total('maintenance'),maintenanceMs=total('maintenanceMs'),
        encoderItems=total('encoderItems'),modelMs=total('modelMs'),modelLoadMs=total('modelLoadMs'),
        paidFee=0,cachedTokens=0)

def paired(trials,arm,ref,checkpoints):
    pairs=[(t,trials[ref,i,j]) for (a,i,j),t in trials.items() if a==arm]
    assert len(pairs)==300
    rescue=sum(x['resolved']>y['resolved'] for x,y in pairs)
    harm=sum(x['resolved']<y['resolved'] for x,y in pairs)
    cases=[]
    for group in range(10):
        members=[pair for pair in pairs if pair[0]['group']==group]
        assert len(members)==30
        cases.append(tuple(sum(v[idx][field] for v in members) for idx in (0,1) for field in ('resolved','tokens')))
    def compare(vector):
        a,b,c,d=vector
        return (a-c)/300,b*c/(a*d) if a*c else None
    diff,cost=compare(map(sum,zip(*cases)))
    assert math.isclose(diff,(rescue-harm)/300)
    rng=random.Random(protocol['seed'])
    reps=[compare(map(sum,zip(*rng.choices(cases,k=10)))) for _ in range(10000)]
    deltas=[r[0] for r in reps]
    ratios=[r[1] for r in reps if r[1] is not None]
    def ci(xs):
        return [pct(xs,.025),pct(xs,.975)] if len(xs)==10000 else [None,None]
    points=[]
    for h in horizons:
        first=checkpoints[arm,h]
        second=checkpoints[ref,h]
        assert first['denominator']==second['denominator']==3*h
        # Observational crossing at sampled horizons only, no interpolation.
        points.append((h,first['solved']>=second['solved']>0 and first['tokensPerSuccess']<second['tokensPerSuccess']))
    begin=next((h for i,(h,_) in enumerate(points) if all(t[1] for t in points[i:])),None)
    low,high=ci(deltas)
    lower,upper=ci(ratios)
    return dict(arm=arm,reference=ref,rescue=rescue,harm=harm,pairs=300,delta=diff,lo=low,hi=high,
        tokenRatio=cost,ratioLo=lower,ratioHi=upper,undefinedBootstraps=10000-len(ratios),
        observedFrom=begin,withinHistoryBounds=bool(low>protocol['margin'] and upper is not None and upper<=protocol['ratio']))

verdicts=grade()
attempt_list=[]
traces=[]
paths=[]
for i,order in enumerate(protocol['orders'],1):
    for name in order:
        path=directory/(str(i)+'-'+name)
        attempts,measures=analyze(path,verdicts)
        attempt_list.extend(attempts)
        traces.extend(measures)
        paths+=list(path.glob('*'))
trials={(a['arm'],a['repeat'],a['id']):a for a in attempt_list}
assert len(trials)==3000
horizons=[1,*range(10,101,10)]
totals={(a,h):aggregate([t for t in traces if t['arm']==a and t['n']==h]) for a in arms for h in horizons}
comparisons=[paired(trials,a,b,totals) for a in arms for b in arms if a!=b]
differences={a:dict(disagree=sum(len({trials[a,i,j]['resolved'] for i in range(1,4)})>1 for j in range(1,101)),
                    choiceChanges=sum(len({trials[a,i,j]['choice'] for i in range(1,4)})>1 for j in range(1,101)),
                    byRep=[totalsRow['solved'] for totalsRow in traces if totalsRow['arm']==a and totalsRow['n']==100]) for a in arms}
save('summary.json',dict(attempts=len(attempt_list),benchmarks=list(totals.values()),contrasts=comparisons,variability=differences))
table('attempts.csv',attempt_list)
table('series.csv',traces)
table('totals.csv',list(totals.values()))
table('paired.csv',comparisons)
paths+=[root/f for f in ('main/protocol.json','attempts.csv','series.csv','totals.csv','paired.csv','summary.json',
                         'verdicts.jsonl','judge.json','inputs/work/main.json','inputs/sealed/main.json')]
(root/'SHA256SUMS').write_text(''.join(sha(p)+'  '+str(p.relative_to(root))+'\n' for p in sorted(paths)))
print(len(trials),len(traces),len(comparisons),sum(t['tokens'] for t in attempt_list))
