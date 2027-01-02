"""Prepare the blinded VibeMemBench inventory without importing any trajectory.
No test/patch/PR fields are loaded. The public file list is filtered first.
"""
import collections
import hashlib
import json
import pathlib
import re
import subprocess
import pyarrow.parquet as pq

data=pathlib.Path('datasets')
revision='11164976b4f920cdb0d0cd570ca572e49acea1e8'
manifest=data/'VibeMemBench.json'
if not manifest.exists():
    url='https://huggingface.co/api/datasets/Tongyi-ConvAI/VibeMemBench/revision/'+revision
    subprocess.run(['curl','-fsSL',url,'-o',manifest],check=True)
info=json.loads(manifest.read_text())
assert info['sha']==revision
tasks=pq.read_table(data/'test.parquet',columns=['instance_id','repo','language','base_commit','image_name']).to_pylist()
assert len(tasks)==111
history=collections.defaultdict(list)
opaque=lambda x: hashlib.sha256(x.encode()).hexdigest()[:16]
for sibling in info['siblings']:
    path=sibling['rfilename']
    if not path.startswith('history/'): continue
    base,language,project,instance,file=path.split('/')
    assert file==instance+'.traj.json' and '..' not in path
    prefix,n=instance.rsplit('-',1)
    assert prefix.lower()==project.lower() and re.fullmatch('[0-9]+',n)
    history[project.lower()].append((int(n),path))
pilot={'js','ts','kotlin','swift'}
summary=collections.Counter()
allow=[]
for target in tasks:
    project,suffix=target['instance_id'].rsplit('-',1)
    assert project.lower()==target['repo'].replace('/','__').lower()
    assert re.fullmatch('[0-9]+',suffix)
    eligible=[path for n,path in history[project.lower()] if n<int(suffix)]
    for path in eligible:
        fields=path.split('/')
        assert fields[2].lower()==project.lower() and int(fields[3].rsplit('-',1)[1])<int(suffix)
        assert fields[3]!=target['instance_id']
    if target['language'] in pilot:
        summary[target['language']]+=1
        allow.append(dict(key=opaque(target['instance_id']),language=target['language'],base=target['base_commit'],
                          image=target['image_name'],history=eligible))
assert len(allow)==29
pathlib.Path('vibe-allowlist.json').write_text(json.dumps(allow,indent=2))
print(json.dumps(dict(revision=revision,targets=len(tasks),languages=summary,pilot=len(allow),
                      distinctProjects=len({x['repo'] for x in tasks}),
                      trajectories=sum(map(len,history.values())),eligible=sum(len(x['history']) for x in allow),
                      allowlistHash=hashlib.sha256(pathlib.Path('vibe-allowlist.json').read_bytes()).hexdigest(),
                      imported=0,evaluated=0),indent=2))
