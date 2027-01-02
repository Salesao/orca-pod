"""One-way download of older, same-repository trajectories. No target trajectory may be fetched."""
import concurrent.futures
import sys
import hashlib
import pathlib
import re
import json
import subprocess
import urllib.parse
import pyarrow.parquet as pq

def sha(x):
    return hashlib.sha256(x).hexdigest()

lab=pathlib.Path.cwd()
out=lab.parent.parent/'vibe'
out.mkdir(exist_ok=True)
data=lab/'datasets'
history=lab/'vibe-inputs'
history.mkdir(exist_ok=True)
revision='11164976b4f920cdb0d0cd570ca572e49acea1e8'
metadata=json.loads((data/'VibeMemBench.json').read_text())
assert metadata['sha']==revision
remote={x['rfilename'] for x in metadata['siblings']}
rows=pq.read_table(data/'test.parquet',columns=['instance_id','repo']).to_pylist()
targets={x['instance_id'] for x in rows}
assert len(targets)==111
tasks={sha(x['instance_id'].encode())[:16]:x for x in rows}
allowed=json.loads((lab/'vibe-allowlist.json').read_text())
assert len(allowed)==(82 if '--extended' in sys.argv else 29)
choices={}
for x in allowed:
    key=x['key']
    item=tasks[key]
    target=item['instance_id']
    project=item['repo'].replace('/','__').lower()
    limit=int(target.rsplit('-',1)[1])
    paths=[]
    for path in x['history']:
        assert path in remote and path.startswith('history/') and '..' not in path
        _,lang,repo,identifier,name=path.split('/')
        assert re.fullmatch(r'[A-Za-z0-9._/-]+',path)
        assert repo.lower()==project and name==identifier+'.traj.json'
        prefix,suffix=identifier.rsplit('-',1)
        assert prefix.lower()==project and suffix.isdigit() and int(suffix)<limit
        if identifier.lower() in {t.lower() for t in targets}:
            continue
        paths.append((int(suffix),path))
    choices[key]=[p for _,p in sorted(paths,reverse=True)[:5]]
(lab/'vibe-selected.json').write_text(json.dumps(choices,indent=2))
def download(path):
    dest=history/sha(path.encode())
    url=f'https://huggingface.co/datasets/Tongyi-ConvAI/VibeMemBench/resolve/{revision}/'+urllib.parse.quote(path)
    if not dest.exists():
        temp=dest.with_suffix('.part')
        result=subprocess.run(['curl','-fsSL','--proto','=https','--proto-redir','=https','--connect-timeout','12',
                               '--max-time','90','--max-filesize','50000000','--retry','2',url,'-o',temp],capture_output=True)
        if result.returncode:
            return dict(key=dest.name,status=result.returncode)
        try:
            json.loads(temp.read_bytes())
        except (ValueError,UnicodeError):
            return dict(key=dest.name,status='malformed')
        temp.rename(dest)
    return dict(key=dest.name,status=0,bytes=dest.stat().st_size,sha256=sha(dest.read_bytes()))
all_paths=sorted({p for selected in choices.values() for p in selected})
print(len(all_paths),sum(map(len,choices.values())),min(map(len,choices.values())),flush=True)
with concurrent.futures.ThreadPoolExecutor(6) as pool, (out/'history-download.jsonl').open('w') as stream:
    for row in pool.map(download,all_paths):
        print(json.dumps(row),file=stream,flush=True)
