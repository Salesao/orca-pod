"""Re-use only matching base excerpts and independently prepared prior-history packets.
First cache, then run one independent, no-tool local attempt per requested mode.
A cached packet is admitted only after re-hashing the complete original code-only prompt.
"""
import argparse
import json
from pathlib import Path
import re
import runpy
import time

import pyarrow.parquet as pq

solver=runpy.run_path(str(Path(__file__).with_name('vibe-solve.py')))
sha, ask, patch, Declined = [solver[n] for n in ('sha','ask','patch','Declined')]
modes=['new-basic','new-local','v15-basic','v15-local','R','Q0','Q1']


def verify(key,base,issue,state,expected):
    assert state['base']==base and state['key']==key
    if sha(solver['prompt'](issue,state['src'],''))!=expected:
        raise Declined('unmatched-code-context')


def store(cache,item,trial,issue):
    key=item['key']
    location=cache/(key+'.json')
    if not location.exists():
        image=item['digest']
        base=item['base']
        assert re.fullmatch('sha256:[a-f0-9]{64}',image) and re.fullmatch('[a-f0-9]{40}',base)
        paths=solver['inventory'](image,base,not item['ready'])
        files,visible,src=solver['sources'](image,base,paths,issue)
        state=dict(key=key,base=base,src=src,files={k:files[k] for k in visible},
                   visible={k:sorted(v) for k,v in visible.items()})
        verify(key,base,issue,state,trial['promptSha'])
        tmp=location.with_suffix('.tmp')
        tmp.write_text(json.dumps(state))
        tmp.replace(location)
        print('cached',key,flush=True)
    else:
        state=json.loads(location.read_text())
        verify(key,item['base'],issue,state,trial['promptSha'])
    return state


def solve(root,tag,state,issue,trial,text):
    key=state['key']
    assert isinstance(text,str) and len(text.encode())<=1024
    folder=root/'lab'/('vibe-predictions-'+tag)
    folder.mkdir(mode=0o700,exist_ok=True)
    target=folder/(key+'.patch')
    t=time.monotonic()
    info=dict(key=key,index=trial['index'],base=state['base'],path=str(target),usage=None,history=bool(text),
              mode=tag,historyBytes=len(text.encode()),historySha=sha(text),language=trial['language'],
              sourceChars=len(state['src']),cachedSourcePrompt=trial['promptSha'])
    diff=''
    try:
        raw=ask(issue,state['src'],text,info)
        diff=patch(raw,state['files'],state['visible'],info)
        info.update(reason='proposed')
    except Declined as e:
        info.update(reason=str(e))
    except Exception as e:
        info.update(reason='infrastructure-'+type(e).__name__)
    with target.open('x') as out:
        out.write(diff)
    result=dict(**info,bytes=len(diff.encode()),sha256=sha(diff),elapsedMs=1000*(time.monotonic()-t))
    with (root/'vibe'/('solutions-'+tag+'.jsonl')).open('a') as log:
        print(json.dumps(result),file=log,flush=True)
    print(tag,key,info['reason'],len(diff),flush=True)


def lines(file):
    return [json.loads(row) for row in file.read_text().splitlines()] if file.exists() else []


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('results',type=Path)
    parser.add_argument('--watch',action='store_true')
    parser.add_argument('--cache-only',action='store_true')
    args=parser.parse_args()
    root=args.results.resolve()
    assert root.name=='OrcaPod-Memory-Results'
    lab=root/'lab'
    cache=lab/'vibe-code'
    cache.mkdir(mode=0o700,exist_ok=True)
    records=root/'vibe'
    meta=json.loads((lab/'bench/vibe-allowlist.json').read_text())
    data=pq.read_table(lab/'bench/datasets/test.parquet',columns=['instance_id','problem_statement']).to_pylist()
    issues={sha(r['instance_id'])[:16]:r['problem_statement'] for r in data}
    errors=set()
    while True:
        base=lines(records/'base.jsonl')
        trials={r['key']:r for r in lines(records/'solutions.jsonl')}
        states={}
        for row in base:
            key=row['key']
            assert re.fullmatch('[0-9a-f]{16}',key) and key==meta[row['index']]['key']
            # Keep unsuccessful image pulls as evidence. Only a later
            # verified base with the same key can supply source excerpts.
            if row.get('revision')!=row['base']:
                continue
            if key not in trials or 'promptSha' not in trials[key] or key in errors:
                continue
            try:
                states[key]=store(cache,row,trials[key],issues[key])
            except Declined as error:
                print('cache failure',key,str(error),flush=True)
                errors.add(key)
        expected=len({r['key'] for r in base if r.get('revision')==r['base']})
        pending=len(meta)>len(base) or expected>len(trials)
        if not args.cache_only:
            for mode in modes:
                tag=mode.lower()
                done={r['key'] for r in lines(records/('solutions-'+tag+'.jsonl'))}
                for key,state in states.items():
                    if key in done:
                        continue
                    packet=lab/'bench/vibe-packets'/(key+'.json')
                    if not packet.exists():
                        pending=True
                        continue
                    evidence=json.loads(packet.read_text())
                    assert evidence['key']==key
                    if mode not in evidence:
                        pending=True
                        continue
                    solve(root,tag,state,issues[key],trials[key],evidence[mode])
        if not args.watch or not pending:
            break
        time.sleep(8)


if __name__=='__main__':
    main()
