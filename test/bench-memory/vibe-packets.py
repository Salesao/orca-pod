"""Generate bounded context from read-only observations, without ingesting trajectories as prompts."""
import collections
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import pyarrow.parquet as pq

lab=Path.cwd()
out=lab.parent.parent/'vibe'
here=Path(__file__).parent.resolve()
dest=lab/'vibe-packets'
dest.mkdir(exist_ok=True)
sha=lambda b:hashlib.sha256(b).hexdigest()
choice=json.loads((lab/'vibe-selected.json').read_text())
known={x['key']:x for x in map(json.loads,(out/'history-download.jsonl').read_text().splitlines()) if not x['status']}
allowed={i['key']:set(i['history']) for i in json.loads((lab/'vibe-allowlist.json').read_text())}
rows=pq.read_table(lab/'datasets/test.parquet',columns=['instance_id','problem_statement']).to_pylist()
targets={x['instance_id'] for x in rows}
items={sha(x['instance_id'].encode())[:16]:x for x in rows}
engines=['new-basic','new-local','v15-basic','v15-local','R','Q0','Q1']
# Ignore the entire user message, system, free text, all outputs, test names, and all writes.
sensitive=re.compile(r'test|fixture|mock|secret|password|credential|private|api.?key|token|env|config|'
                     r'ignore|prompt|system|instruction|execute|reveal|previous|override|[a-f0-9]{12}',re.I)
file_pattern=re.compile(r'(?<![A-Za-z0-9_-])([a-zA-Z][a-zA-Z0-9_-]{1,39}\.(?:ts|tsx|js|jsx|mjs|kt|java|swift|css|py|go|rs|php))\b')
read_cmd=re.compile(r'^(?:rg|grep|cat|sed\s+-n|head|tail|ls|find|wc|pwd|git\s+(?:status|ls-files))\b')
write_cmd=re.compile(r'>>?|<<|\b(?:apply_patch|patch|tee|replace|writeFile|touch|echo|perl|python3?|node|rm|mv|cp)\b|\bsed\s+-i')
symbol=re.compile(r"""(?<=[\x22\x27])([a-zA-Z][a-zA-Z0-9_]{3,37})(?=[\x22\x27])""")
def card(path):
    key=sha(path.encode())
    if key not in known:return None
    content=(lab/'vibe-inputs'/key).read_bytes()
    assert sha(content)==known[key]['sha256']
    files=collections.Counter()
    symbols=collections.Counter()
    reads=0
    for m in json.loads(content)['messages']:
        if m.get('role')!='assistant': continue
        stop=False
        for t in m.get('tool_calls') or []:
            action=t.get('function',{})
            if action.get('name')!='bash': continue
            try:
                cmd=json.loads(action['arguments'])['command']
            except (TypeError,ValueError,KeyError):continue
            if not isinstance(cmd,str):continue
            for line in re.split(r'[\n;&|]',cmd):
                if re.search(r'\b(?:apply_patch|writeFile|write_text|write_bytes|patch|tee)\b|\bsed\s+-i|(?:^|\s)>{1,2}\s*[^&/]',line):
                    stop=True
                    break
                if not read_cmd.match(line.strip()) or write_cmd.search(line):continue
                reads+=1
                files.update(x for x in file_pattern.findall(line) if not sensitive.search(x))
                if re.match(r'^\s*(?:grep|rg)\s',line):
                    symbols.update(x for x in symbol.findall(line) if not sensitive.search(x))
        if stop: break
    if not (files or symbols):return None
    title=' '.join(k for k,_ in files.most_common(5)) or 'Identifier lookup'
    labels=' '.join(k for k,_ in symbols.most_common(4)) or 'none'
    return f'# {title}\nEarlier inspection, {reads} read actions. Search terms: {labels}.'
def extract(key):
    item=items[key]
    target=item['instance_id']
    project,n=target.rsplit('-',1)
    docs=[]
    for path in choice[key]:
        assert path in allowed[key]
        previous=path.split('/')[3]
        prefix,suffix=previous.rsplit('-',1)
        assert previous not in targets and prefix.lower()==project.lower() and int(suffix)<int(n)
        value=card(path)
        if value and not any(d['text']==value for d in docs):
            docs.append(dict(id='file:docs/superpowers/specs/'+sha(path.encode())[:18]+'.md',text=value,day=len(docs)+1))
    terms=re.findall(r'[A-Za-z][A-Za-z0-9_]{2,36}',item['problem_statement'])
    query=' '.join(dict.fromkeys(t for t in terms if not sensitive.search(t)))[:640] or 'Identifiers'
    return docs,query
def trial(key,docs,q,engine):
    if not docs:
        return '',dict(status='no-safe-history',hits=0)
    with tempfile.TemporaryDirectory(dir=lab/'tmp') as tmp:
        env=dict(PATH=os.environ['PATH'],HOME=tmp,TMPDIR=tmp,XDG_CACHE_HOME=tmp,ORCA_SESSION_ID='trial',
                 ORCA_MODEL_HOME=str(lab.parent/'home/.orca-pod/models-v1'),LANG='en_US.UTF-8')
        proc=subprocess.run(['node',here/'experiment.mjs',engine,lab,lab.parent/'source'],cwd=tmp,env=env,
               input=json.dumps(dict(docs=docs,questions=[dict(q=q)],mixed=False,batch=True,client='native')),
               text=True,capture_output=True,timeout=100)
        if proc.returncode:
            (lab/f'vibe-{key}-{engine}.err').write_text(proc.stderr)
            return '',dict(status=proc.returncode,hits=0)
        record=next(x for x in map(json.loads,proc.stdout.splitlines()) if x['op']=='query')
        table={x['id']:x['text'] for x in docs}
        text=''
        for id in record['ids']:
            proposed=text+table[id]+'\n'
            if len(proposed.encode())>1024:break
            text=proposed
        return text,dict(status=0,hits=len(record['ids']),bytes=len(text.encode()),sha256=sha(text.encode()),
                         encoded=record.get('diagnostics',{}).get('encoded'))
for key in choice:
    docs,q=extract(key)
    print(key,len(docs),flush=True)
    if '--check' in sys.argv:continue
    index=out/f'history-{key}.json'
    if index.exists() and (dest/f'{key}.json').exists():continue
    stats=dict(key=key,permitted=len(choice[key]),distinctSafe=len(docs),engines={})
    packet=dict(key=key)
    with concurrent.futures.ThreadPoolExecutor(1 if '--serial' in sys.argv else 4) as pool:
        jobs={engine:pool.submit(trial,key,docs,q,engine) for engine in engines}
        for engine,job in jobs.items():
            packet[engine],stats['engines'][engine]=job.result()
    index.write_text(json.dumps(stats))
    temp=dest/f'{key}.tmp'
    temp.write_text(json.dumps(packet))
    temp.rename(dest/f'{key}.json')
