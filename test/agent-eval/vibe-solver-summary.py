"""Integrity and usage report for local VibeMemBench attempts, without access to any judge."""
import collections
import hashlib
import json
from pathlib import Path
import sys

root=Path(sys.argv[1]).resolve()
assert root.name=='OrcaPod-Memory-Results'
lab=root/'lab'
logs=root/'vibe'
here=Path(__file__).parent
modes=['code','new-basic','new-local','v15-basic','v15-local','r','q0','q1']


def sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def read(file):
    return [json.loads(row) for row in file.read_text().splitlines()] if file.exists() else []


available={v['key']:v['base'] for v in read(logs/'base.jsonl') if v.get('revision')==v['base']}
baseline={trial['key']:trial for trial in read(logs/'solutions.jsonl')}
out=dict(readyBases=len(available),scripts={filename:sha(here/filename) for filename in
    ('vibe-solve.py','vibe-paired.py','vibe-vm.py','local.py')},modes={})
for mode in modes:
    tag='' if mode=='code' else '-'+mode
    file=logs/('solutions'+tag+'.jsonl')
    trials=read(file)
    ids=[trial['key'] for trial in trials]
    assert len(set(ids))==len(ids)
    for row in trials:
        key=row['key']
        assert row['base']==available[key]
        target=lab/('vibe-predictions'+tag)/(key+'.patch')
        assert target.resolve()==Path(row['path']).resolve() and not target.is_symlink()
        assert sha(target)==row['sha256'] and target.stat().st_size==row['bytes']
        assert bool(row['bytes'])==(row['reason']=='proposed')
        if mode!='code':
            assert row['cachedSourcePrompt']==baseline[key]['promptSha']
            if not row['history']:
                assert row['promptSha']==baseline[key]['promptSha']
    charged=[r['usage'] for r in trials if r.get('usage')]
    out['modes'][mode]=dict(n=len(trials),missing=sorted(set(available)-set(ids)),
        reasons=dict(collections.Counter(r['reason'] for r in trials)),packetsWithPrior=sum(r['history'] for r in trials),
        tokenUsageAvailable=len(charged),tokens={field:sum(r[field] for r in charged)
           for field in ('prompt_tokens','completion_tokens','total_tokens')},
        elapsedMs=sum(r['elapsedMs'] for r in trials),modelMs=sum(r.get('modelMs',0) for r in trials),
        allSourceReadsMs=sum(r.get('readMs',0) for r in trials),resultsSha=sha(file) if file.exists() else None)
print(json.dumps(out,indent=2))
