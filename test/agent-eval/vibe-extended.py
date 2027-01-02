"""One attempt per engine on each additional verified Vibe base. No execution here."""
import hashlib
import json
from pathlib import Path
import re
import runpy
import sys
import time
import pyarrow.parquet as pq

here=Path(__file__).parent
solver=runpy.run_path(str(here/'vibe-solve.py'))
inventory,sources,patch,ask,prompt,sha,Declined=[solver[k] for k in (
    'inventory','sources','patch','ask','prompt','sha','Declined')]
root=Path(sys.argv[1]).resolve()
assert root.name=='OrcaPod-Memory-Results' and root.parent.name=='vibe-extended'
lab=root/'lab'
records=root/'vibe'
bench=lab/'bench'
cache=lab/'vibe-code'
cache.mkdir(mode=0o700,exist_ok=True)
extensions=re.compile(r'^[A-Za-z0-9][A-Za-z0-9_./+@-]*\.(?:py|go|rs|java|php)$')
modes=['code','new-basic','new-local','v15-basic','v15-local','R','Q0','Q1']
allowed=json.loads((bench/'vibe-allowlist.json').read_text())
eligible={r['key'] for r in json.loads((bench/'vibe-eligible.json').read_text()) if r['eligible']}
assert len(allowed)==len(eligible)==82
assert sha((bench/'vibe-allowlist.json').read_text())==json.loads((root.parent/'eligibility.json').read_text())['allowlist']
data=pq.read_table(bench/'datasets/test.parquet',columns=['instance_id','problem_statement']).to_pylist()
issues={sha(r['instance_id'])[:16]:r['problem_statement'] for r in data}
assert not any(solver['skip'].search(issues[k]) for k in eligible)

def lines(p):
    return [json.loads(s) for s in p.read_text().splitlines() if s.endswith('}')] if p.exists() else []

def evidence(row,key,issue):
    path=cache/(key+'.json')
    if not path.exists():
        t=time.monotonic()
        try:
            paths=inventory(row['digest'],row['base'],not row['ready'],extensions)
            files,visible,src=sources(row['digest'],row['base'],paths,issue)
            state=dict(src=src,files={k:files[k] for k in visible},visible={k:sorted(v) for k,v in visible.items()},
                       promptSha=sha(prompt(issue,src,'',True)))
        except Declined as err:
            if str(err) not in ('no-allowed-source','no-text-slice','binary-source'):
                raise
            state=dict(reason=str(err))
        state.update(key=key,base=row['base'],readMs=(time.monotonic()-t)*1000)
        with path.open('x') as out:
            json.dump(state,out)
    state=json.loads(path.read_text())
    assert state['key']==key and state['base']==row['base']
    if 'src' in state:
        assert sha(prompt(issue,state['src'],'',True))==state['promptSha']
    return state

def log(mode):
    return records/('solutions'+('' if mode=='code' else '-'+mode.lower())+'.jsonl')

def solve(row,key,mode,issue,state,prior):
    tag=mode.lower()
    folder=lab/('vibe-predictions'+('' if mode=='code' else '-'+tag))
    folder.mkdir(mode=0o700,exist_ok=True)
    target=folder/(key+'.patch')
    assert isinstance(prior,str) and len(prior.encode())<=1024
    info=dict(key=key,index=row['index'],base=row['base'],path=str(target),usage=None,history=bool(prior),
              mode=tag,historyBytes=len(prior.encode()),historySha=sha(prior),language=row['language'],
              sourceChars=len(state.get('src','')),cachedSourcePrompt=state.get('promptSha'),
              readMs=state['readMs'] if mode=='code' else 0)
    t=time.monotonic()
    diff=''
    try:
        if 'reason' in state:
            raise Declined(state['reason'])
        raw=ask(issue,state['src'],prior,info,True)
        diff=patch(raw,state['files'],state['visible'],info)
        info.update(reason='proposed')
    except Declined as err:
        info.update(reason=str(err))
    except Exception as err:
        info.update(reason='infrastructure-'+type(err).__name__)
    if not prior:
        assert state.get('promptSha')==info.get('promptSha')
    with target.open('x') as out:
        out.write(diff)
    result=dict(**info,bytes=len(diff.encode()),sha256=sha(diff),elapsedMs=1000*(time.monotonic()-t))
    with log(mode).open('a') as out:
        print(json.dumps(result),file=out)
    print(tag,key,info['reason'],len(diff),flush=True)

done={m:{r['key'] for r in lines(log(m))} for m in modes}
while True:
    rows=lines(records/'base.jsonl')
    for row in rows:
        key=row['key']
        if all(key in done[m] for m in modes) or row.get('revision')!=row['base'] or row.get('error'):
            continue
        meta=allowed[row['index']]
        assert key==meta['key'] and key in eligible and re.fullmatch('[a-f0-9]{16}',key)
        assert meta['image']==row['image'] and meta['base']==row['base']
        assert re.fullmatch('sha256:[a-f0-9]{64}',row['digest']) and re.fullmatch('[a-f0-9]{40}',row['base'])
        state=evidence(row,key,issues[key])
        packet=bench/'vibe-packets'/(key+'.json')
        for mode in modes:
            if key in done[mode]: continue
            prior=''
            if mode!='code':
                if not packet.exists():break
                report=json.loads((records/('history-'+key+'.json')).read_text())
                evidence_packet=json.loads(packet.read_text())
                assert report['key']==evidence_packet['key']==key
                prior=evidence_packet[mode]
                stats=report['engines'][mode]
                assert stats['status']==0 and sha(prior)==stats['sha256'] or (
                    stats['status']=='no-safe-history' and not prior and not report['distinctSafe'])
            solve(row,key,mode,issues[key],state,prior)
            done[mode].add(key)
    if '--watch' not in sys.argv or all(len(d)==len(allowed) for d in done.values()) or (records/'stop-solver').exists():
        break
    time.sleep(5)
