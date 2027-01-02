"""Three blinded repeat trials for the smallest key per extension language.

Never read test metadata or use outcomes to choose targets. Re-use only the
verified base and frozen public input. Keep all non-deterministic changes.
"""
from pathlib import Path
import runpy
import json
import re
import sys
import time
import hashlib
import pyarrow.parquet as pq

here=Path(__file__).parent
root=Path(sys.argv[1]).resolve()
assert root.name=='OrcaPod-Memory-Results' and root.parent.name=='vibe-extended'
bench=root/'lab/bench'
out=root.parent/'repeats'
solver=runpy.run_path(str(here/'vibe-solve.py'))
ask,patch,prompt,sha,Declined=[solver[k] for k in ('ask','patch','prompt','sha','Declined')]
allowed=json.loads((bench/'vibe-allowlist.json').read_text())
assert len(allowed)==82
targets=[min((row['key'],i,lang) for i,row in enumerate(allowed) if row['language']==lang)
         for lang in sorted(set(row['language'] for row in allowed))]
modes=['code','new-basic','new-local','v15-basic','v15-local','R','Q0','Q1']
read=lambda path:json.loads(path.read_bytes())
def records(path):
    if not path.exists():return []
    return [json.loads(v) for v in path.read_text().splitlines() if v.endswith('}')]
configuration=dict(targets=[list(t) for t in targets],modes=modes,orders=[modes,modes[::-1],modes[4:]+modes[:4]],
   attempts=120,selector='minimum sha256(instance_id) prefix within each extension language',
   noSubstitution=True,temperature=0,model='Qwen2.5-Coder-3B-Instruct 4-bit MLX',maxTokens=512,
   scripts={f:hashlib.sha256((here/f).read_bytes()).hexdigest() for f in ('vibe-solve.py','vibe-extended.py','vibe-repeat.py')})
if '--plan' in sys.argv:
    out.mkdir()
    with (out/'protocol.json').open('x') as outp:json.dump(configuration,outp,indent=2)
    sys.exit(0)
assert read(out/'protocol.json')==configuration
tasks=pq.read_table(bench/'datasets/test.parquet',columns=['instance_id','problem_statement']).to_pylist()
issues={sha(t['instance_id'])[:16]:t['problem_statement'] for t in tasks}
def attempt(key,i,lang,seq,arm,state,primary,evidence):
    issue=issues[key]
    assert not solver['skip'].search(issue)
    assert 'src' in state and state['key']==key
    assert state['base']==primary['base']==allowed[i]['base']
    assert sha(prompt(issue,state['src'],'',True))==state['promptSha']
    prior=evidence[arm] if arm!='code' else ''
    assert sha(prior)==primary['historySha'] and len(prior.encode())<=1024
    record=dict(key=key,index=i,lang=lang,repeat=seq,mode=arm,usage=None,base=state['base'])
    diff=''
    start=time.monotonic()
    try:
        text=ask(issue,state['src'],prior,record,True)
        diff=patch(text,state['files'],state['visible'],record)
        record.update(reason='proposed')
    except Declined as err:
        record.update(reason=str(err))
    except Exception as err:
        record.update(reason='infrastructure-'+type(err).__name__)
    assert record['promptSha']==primary['promptSha']
    record.update(sha256=sha(diff),bytes=len(diff.encode()),elapsedMs=1000*(time.monotonic()-start))
    path=out/f'{key}-{seq}-{arm}.patch'
    with path.open('x') as f:f.write(diff)
    with (out/'predictions.jsonl').open('a') as f:print(json.dumps(record),file=f)
    print(key,seq,arm,record['reason'],flush=True)
done={(r['key'],r['repeat'],r['mode']) for r in records(out/'predictions.jsonl')}
while True:
    for key,i,lang in targets:
        inputs={}
        for arm in modes:
            suffix='' if arm=='code' else '-'+arm.lower()
            items=records(root/'vibe'/('solutions'+suffix+'.jsonl'))
            if any(r['key']==key for r in items):inputs[arm]=next(r for r in items if r['key']==key)
        if len(inputs)!=len(modes):continue
        state=read(root/'lab/vibe-code'/(key+'.json'))
        evidence=read(bench/'vibe-packets'/(key+'.json'))
        assert evidence['key']==key
        if not state.get('src'):continue
        for seq,order in enumerate(configuration['orders'],1):
            for arm in order:
                tag=(key,seq,arm)
                if tag in done:continue
                attempt(key,i,lang,seq,arm,state,inputs[arm],evidence)
                done.add(tag)
    if len(done)==120 or '--watch' not in sys.argv or (out/'stop').exists():break
    time.sleep(12)
