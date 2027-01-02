"""One-way evaluator. Only public predictions enter. Test data stays outside solver trees."""
import sys, pathlib, hashlib, subprocess, json, time, base64, re, runpy, os
import pyarrow.parquet as pq
root=pathlib.Path(sys.argv[1]).resolve()
lab=root/'lab'
rev='faf754671f5b850e1b4d1ff870db37a6a2480df6'
vendor=lab/'vibe-judge'
vendor.mkdir(exist_ok=True)
for mod,sha in {'eval':'e580d953b75e5182a66ffd2fecfbf9c756dadd89db767cfd42bd251f956a7108',
                'log_parsers':'818560dab8da86cecc31cd9484a0f2b770359e59c51613316a391b58a73885e1',
                'swe_constants':'823dd1ef512d363ed5d4dce05d70f22d7f93b25722cda5b0971f17010f5168a5'}.items():
    file=vendor/(mod+'.py')
    if not file.exists():
        subprocess.run(['curl','-fsSL',f'https://raw.githubusercontent.com/AlibabaResearch/DAMO-ConvAI/{rev}/VibeMemBench/scripts/vendor/{mod}.py','-o',file],check=True)
    if hashlib.sha256(file.read_bytes()).hexdigest()!=sha: raise ValueError('Unverified parser')
judge=runpy.run_path(str(vendor/'eval.py'))
norm=judge['_normalize_test_name']
vm=runpy.run_path(str(pathlib.Path(__file__).with_name('vibe-vm.py')))
targets=pq.read_table(lab/'bench/datasets/test.parquet',columns=['instance_id','image_name','base_commit','PASS_TO_PASS','FAIL_TO_PASS','install_config','test_patch']).to_pylist()
items={hashlib.sha256(t['instance_id'].encode()).hexdigest()[:16]:t for t in targets}
def apply(patch):
    encoded=base64.b64encode(patch).decode()
    return f"echo '{encoded}' | base64 -d | git apply --3way --recount --ignore-space-change --whitespace=nowarn -\n"
def evaluate(row,patch):
    t=items[row['key']]
    base=t['base_commit']
    if not re.fullmatch('[a-f0-9]{40}',base) or row['image']!=t['image_name'] or row['revision']!=base:
        raise ValueError('base')
    if not re.fullmatch('sha256:[a-f0-9]{64}',row['digest']): raise ValueError('image digest')
    # No flags, paths, metadata or scripts obtained from the dataset are
    # shell-interpolated on the host. A fresh container receives stdin only.
    config=t['install_config']
    parser=judge['get_parser'](config['log_parser'])
    command=config['test_cmd']
    if isinstance(command,list): command='\n'.join(command)
    script=f'''set -e
test "$(git rev-parse HEAD)" = {base}
git restore --source=HEAD --staged --worktree -- .
git diff --quiet HEAD --
echo BASE_OK
'''
    if patch: script+=apply(patch)
    script+='echo CANDIDATE_OK\n'+apply(t['test_patch'].encode())+'echo FIXTURE_OK\n'+command+'\n'
    result=vm['run'](row['digest'],'timeout 150 /bin/bash -s 2>&1',stdin=script.encode(),timeout=170)
    text=result.stdout.decode('utf-8','replace')
    raw=(text+result.stderr.decode('utf-8','replace')).encode()
    log_hash=hashlib.sha256(raw).hexdigest()
    directory=vendor/'logs'
    directory.mkdir(exist_ok=True)
    (directory/log_hash).write_bytes(raw)
    f2p=list(map(norm,t['FAIL_TO_PASS']))
    p2p=list(map(norm,t['PASS_TO_PASS']))
    out=dict(exit=result.returncode,output=log_hash,size=len(raw),failToPass=len(f2p),passToPass=len(p2p),
             changed=bool(patch),parser=config['log_parser'])
    for marker,reason in [('BASE_OK','environment'),('CANDIDATE_OK','invalid-patch'),('FIXTURE_OK','test-patch-error')]:
        if marker not in text: return dict(out,outcome=reason)
    verdict={norm(k):v for k,v in parser(text.partition('FIXTURE_OK')[2]).items()}
    passed={k for k,v in verdict.items() if v=='PASSED'}
    exact=sorted(passed)==sorted(f2p+p2p)
    resolved=bool(f2p) and all(k in passed for k in f2p+p2p)
    reason='resolved' if resolved else 'failed'
    if result.returncode==124 or not verdict: reason='timeout' if result.returncode==124 else 'no-test-results'
    return dict(out,outcome=reason,exact=exact,parsed=len(verdict),
                f2p=sum(k in passed for k in f2p),p2p=sum(k in passed for k in p2p))
mode=sys.argv[2]
assert re.fullmatch('[a-z0-9-]+',mode)
def rows(path):
    if path.exists():
        for line in path.read_text().splitlines():
            if line.endswith('}'): yield json.loads(line)
path=root/'vibe'/('evaluated-'+mode+'.jsonl')
done={r['key'] for r in rows(path)}
# Identical patch + image + fixture uses the same deterministic test evidence.
# A reused result is not an independent trial or a second charge.
prior={(r['key'],r['sha']):r for previous in sorted((root/'vibe').glob('evaluated-*.jsonl'))
       for r in rows(previous) if r.get('output') and 'reuse' not in r}
for row in rows(root/'vibe/base.jsonl'):
    key=row['key']
    if key in done or row.get('revision')!=row['base']: continue
    if int(row['index'])%int(os.environ.get('SHARDS',1))!=int(os.environ.get('SHARD',0)): continue
    predictions=lab/('vibe-predictions' if mode=='code' else 'vibe-predictions-'+mode)
    if mode=='empty': patch=b''
    else:
        file=predictions/(key+'.patch')
        if not file.is_file(): continue
        patch=file.read_bytes()
    start=time.monotonic()
    existing=prior.get((key,hashlib.sha256(patch).hexdigest()))
    try:
        if existing:
            result={k:v for k,v in existing.items() if k not in ('key','index','mode','sha','elapsed')}
            result['reuse']=existing['mode']
        else: result=evaluate(row,patch)
    except Exception as e: result=dict(outcome='judge-error',reason=type(e).__name__)
    output=dict(key=key,index=row['index'],mode=mode,sha=hashlib.sha256(patch).hexdigest(),elapsed=time.monotonic()-start,**result)
    with path.open('a') as f: print(json.dumps(output),file=f)
    print(key,result.get('outcome'),round(output['elapsed'],2),flush=True)
