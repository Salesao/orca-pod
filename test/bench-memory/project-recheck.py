"""Verify the frozen private inputs and compare source order after a retrieval change."""
import concurrent.futures
import json
import re
import subprocess
import sys
from pathlib import Path
from projects import build,environment,here,lab,out,project_names,sha

plan=json.loads((out/'plan.json').read_text())
assert plan['sourceSha']==sha((here/'projects.py').read_bytes())
root=Path(sys.argv[1]).resolve()
repos=project_names(root)
if list(plan['repositoryHeads'])!=repos:
    raise ValueError('Project selection or order changed since the plan was recorded')
measure=Path(sys.argv[2]).resolve()
offsets=tuple(int(x) for x in sys.argv[3:]) or (0,10)
assert len(offsets)>=2 and len(set(offsets))==len(offsets) and all(0<=i<=100 and i%10==0 for i in offsets)

def lines(folder):
    return [x['ids'] for x in map(json.loads,(folder/'rows.jsonl').read_text().splitlines()) if x['op']=='query']
def trial(i,engine,payload,repo):
    return [compare(i,engine,payload,repo,original,current) for original,current in zip(offsets,offsets[1:])]

def compare(i,engine,payload,repo,base,offset):
    old=out/'runs'/f'{engine}-{i+base}'
    current=out/'runs'/f'{engine}-{i+offset}'
    if not current.exists():
        p=subprocess.run([sys.executable,'-B',measure,engine,'project',str(i+offset)],env=environment,
                         input=json.dumps(payload).encode(),capture_output=True,timeout=240)
        assert p.returncode==0
    before,after=[json.loads((f/'process.json').read_text()) for f in (old,current)]
    assert before['payloadSha']==after['payloadSha'] and before['status']==after['status']==0
    a,b=lines(old),lines(current)
    diff=[j for j,(u,v) in enumerate(zip(a,b,strict=True)) if u!=v]
    first=[j for j in diff if a[j][:1]!=b[j][:1]]
    top5=[j for j in diff if a[j][:5]!=b[j][:5]]
    held=json.loads((out/(repo+'.json')).read_text())['held']
    def outcome(ids,row):
        options=[k for k in ids if k!=row['anchor']][:5]
        return int(bool(set(row['targets']).intersection(options)))
    oldHits=[outcome(x,y) for x,y in zip(a,held,strict=True)]
    newHits=[outcome(x,y) for x,y in zip(b,held,strict=True)]
    return dict(engine=engine,repo=repo,original=i+base,current=i+offset,inputs=before['payloadSha'],queries=len(a),changedTop1=first,
                originalHit5=sum(oldHits),actualHit5=sum(newHits),
                changedHit5=[j for j in range(len(a)) if oldHits[j]!=newHits[j]],
                changedTop5=top5,changedOrder=diff)
with concurrent.futures.ThreadPoolExecutor(2) as pool:
    jobs=[]
    cues={}
    for i,repo in enumerate(repos):
        payload,meta=build(root,repo,plan['repositoryHeads'][repo])
        assert meta==json.loads((out/(repo+'.json')).read_text())
        cues[repo]=[j for j,x in enumerate(payload['questions'])
                    if re.search(r'\b(current|currently|now|today|latest)\b',x['q'],re.I)]
        for engine in ('new-basic','new-local'):
            jobs.append(pool.submit(trial,i,engine,payload,repo))
    (out/'current-applicability.json').write_text(json.dumps(cues))
    print(json.dumps([row for job in jobs for row in job.result()],indent=2))
