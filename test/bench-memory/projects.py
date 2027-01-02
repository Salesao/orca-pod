"""Read-only, offline co-change prediction. Commit messages and file bodies are never read."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

lab=Path.cwd()
out=lab.parent.parent/'projects'
here=Path(__file__).parent.resolve()
def project_names(root):
    config=os.environ.get('ORCA_EVAL_PROJECTS')
    if not config:
        raise ValueError('Set ORCA_EVAL_PROJECTS to a private project manifest')
    data=json.loads(Path(config).read_text())
    if not isinstance(data,dict) or len(data)!=4:
        raise ValueError('Expected four sibling repositories')
    for name in data:
        if not re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_.-]*',name) or (root/name).resolve()!=root/name:
            raise ValueError('Invalid sibling directory')
    return list(data)

engines=['new-basic','v15-basic','new-local','v15-local','R','Q0','Q1']
suffixes=('.dart','.js','.jsx','.ts','.tsx','.kt','.swift','.go','.java')
policy='(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(deny network-bind (local ip "*:*"))'
environment=dict(PATH=os.environ['PATH'],HOME=str(lab/'home'),TMPDIR=str(lab/'tmp'),XDG_CACHE_HOME=str(lab/'.cache'),
                 LANG='en_US.UTF-8',GIT_OPTIONAL_LOCKS='0',GIT_NO_LAZY_FETCH='1',GIT_CONFIG_NOSYSTEM='1',GIT_TERMINAL_PROMPT='0')
def sha(data):
    return hashlib.sha256(data).hexdigest()
def digest(s):
    return sha(s.encode())
def write(name,obj):
    with (out/name).open('x') as stream:
        print(json.dumps(obj,indent=2),file=stream)
def git(project,*args):
    return subprocess.check_output(['git','-C',project,'-c','core.fsmonitor=false','--no-pager',*args],
                                   env=environment,stderr=subprocess.DEVNULL).decode(errors='replace')
def clean(path):
    if not path.endswith(suffixes) or not re.fullmatch(r'[A-Za-z0-9._/-]+',path):
        return False
    return not re.search(r'(?:^|/)(?:test|tests|build|vendor|generated|node_modules|dist|fixtures|mocks|third.party)/|'
                         r'\.(?:freezed|g|test|spec|gen|generated|min)\.|secret|credential|config|password|token|keychain|'
                         r'firebase|keystore|private|signing|[a-f0-9]{16}',path,re.I)
def words(path):
    parts=path.rsplit('.',1)[0].split('/')[-4:]
    tokens=re.findall('[A-Z]+(?=[A-Z][a-z]|$)|[A-Z]?[a-z]+',' '.join(parts))
    return list(dict.fromkeys(t.lower() for t in tokens if 2<=len(t)<=20 and t.lower() not in ('lib','src','app','main')))[:12]
def build(root,repo,rev):
    project=root/repo
    history=git(project,'rev-list','--first-parent','--max-count=121',rev).splitlines()
    assert len(history)==121
    cutoff=history[40]
    def names(*args):
        return {p for p in git(project,*args).split('\0') if clean(p) and words(p)}
    inventory=names('ls-tree','-r','--name-only','-z',cutoff)
    def edits(j):
        return names('diff-tree','--no-ext-diff','--no-textconv','--no-renames','-r','--name-only','--diff-filter=AM','-z',
                     history[j+1],history[j])
    key=lambda path:digest(repo+'|'+path)
    recent={}
    neighbors={}
    for j in range(40,120):
        changes=edits(j)
        if not 1<=len(changes)<=30:
            continue
        eligible=changes&inventory
        for path in sorted(eligible,key=key):
            recent.setdefault(path,j)
            linked=neighbors.setdefault(path,{})
            for neighbor in sorted(eligible-{path},key=key):
                linked[neighbor]=linked.get(neighbor,0)+1
    selected=list(recent)[:120]
    source=lambda p:'file:docs/superpowers/specs/'+key(p)[:18]+'.md'
    docs=[]
    for i,p in enumerate(selected):
        linked=neighbors[p]
        top=sorted(linked,key=lambda k:(-linked[k],key(k)))[:5]
        body='# '+' '.join(words(p))+'\n'+'\n'.join(' '.join(words(k)) for k in top)
        docs.append(dict(id=source(p),text=body,day=120-i))
    assert len(docs)>=10 and len(set(d['id'] for d in docs))==len(docs)
    held=[]
    excluded=dict(outsideSize=0,noKnownAnchor=0)
    for j in reversed(range(40)):
        changes=edits(j)
        if not 2<=len(changes)<=30:
            excluded['outsideSize']+=1
            continue
        anchors=changes&inventory
        if not anchors:
            excluded['noKnownAnchor']+=1
            continue
        anchor=min(anchors,key=lambda p:digest(history[j]+'|'+p))
        targets=changes-{anchor}
        held.append(dict(commit=history[j],anchor=source(anchor),q=' '.join(words(anchor)),
                         targets=sorted(source(p) for p in targets),reachable=sorted(source(p) for p in targets&set(selected))))
    assert held
    raw=dict(docs=docs,questions=[dict(q=r['q']) for r in held])
    safe=[{k:v for k,v in row.items() if k!='q'} for row in held]
    meta=dict(repo=repo,head=rev,cutoff=cutoff,inventory=len(inventory),priorTouched=len(recent),excluded=excluded,
              inputs=sha(json.dumps(raw).encode()),size=len(docs),questions=len(safe),
              recency=[doc['id'] for doc in docs],held=safe)
    return raw,meta
def run():
    assert sys.platform=='darwin'
    root=Path(sys.argv[1]).resolve()
    repos=project_names(root)
    out.mkdir(exist_ok=True,parents=True)
    (out/'runs').mkdir(exist_ok=True)
    snapshot=out/'plan.json'
    if not snapshot.exists():
        write('plan.json',dict(created=time.time(),repositoryHeads={r:git(root/r,'rev-parse','--verify','HEAD').strip() for r in repos},
            holdout=40,past=80,maxDocs=120,maxChanges=30,engines=engines,sourceSha=sha(Path(__file__).read_bytes()),
            labels='One hash-selected anchor from pre-cutoff inventory, predict other changed paths. Exclude anchor in scorer.',
            measures=['Hit@1','Hit@5','Recall@5','MRR@9','cpuMs','peakBytes','durationMs'],policy=policy))
    plan=json.loads(snapshot.read_text())
    if list(plan['repositoryHeads'])!=repos:
        raise ValueError('Project selection or order changed since the plan was recorded')
    for i,repo in enumerate(repos):
        payload,meta=build(root,repo,plan['repositoryHeads'][repo])
        if (out/(repo+'.json')).exists():
            assert meta==json.loads((out/(repo+'.json')).read_text())
        else:
            write(repo+'.json',meta)
        print(repo,meta['size'],meta['questions'],flush=True)
        for engine in engines[::1 if i%2==0 else -1]:
            folder=out/'runs'/f'{engine}-{i}'
            if folder.exists():
                continue
            process=subprocess.run([sys.executable,'-B',here/'measure.py',engine,'project',str(i)],
                                   env=environment,input=json.dumps(payload).encode(),
                                   stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=600)
            print(repo,engine,process.returncode,flush=True)
            if process.returncode:
                raise RuntimeError(f'{repo} {engine} failed, review local error metadata')
if __name__=='__main__':
    run()
