"""Measure one run. Child processes see neither oracle files nor the user's profile."""
import hashlib
import pathlib
import tempfile
import json
import ctypes
import os
import shutil

import psutil
import resource
import subprocess
import sys
import time

lab=pathlib.Path.cwd().resolve()
source=lab.parent/'source'
bench=lab.parent.parent/'bench'
archive=lab.parent/'OrcaPod-Memory-Research-v1.5.0'
scripts=pathlib.Path(__file__).parent.resolve()
node=shutil.which('node')
engine,split,index=sys.argv[1:4]
assert engine in ['R','Q0','Q1','v15-basic','v15-local','new-basic','new-local','new-always','new-off']
mixed=split=='mixed'
private=split=='project'
dest=bench/'runs'/f'{engine}-{split}-{index}'
if private:
    dest=lab.parent.parent/'projects/runs'/f'{engine}-{index}'
dest.mkdir(parents=True)
if private:
    source_data=json.load(sys.stdin)
    docs,queries=source_data['docs'],source_data['questions']
elif split in ('closed','pilot'):
    docs=json.loads((lab/'stories'/split/'corpus.json').read_text())
    queries=json.loads((lab/'stories'/split/'queries.json').read_text())
else:
    docs=json.loads((archive/'OrcaPod-Search/corpus.json').read_text())
    queries=json.loads((archive/'OrcaPod-Search'/('dev.json' if split=='dev' else 'test.json')).read_text())
if mixed:
    queries=queries[:80]+queries[:20]
    assert len(queries)==100
payload=dict(docs=docs,questions=[{'q':q['q']} for q in queries],mixed=mixed,client='cli' if split=='cli' else 'native')
if private:
    payload['batch']=True
stream=json.dumps(payload,ensure_ascii=True).encode()
with tempfile.TemporaryDirectory(dir=lab/'tmp') as tmp:
    env=dict(PATH=os.environ['PATH'],HOME=tmp,TMPDIR=tmp,XDG_CACHE_HOME=tmp,ORCA_SESSION_ID='trial',
             ORCA_MODEL_HOME=str(lab.parent/'home/.orca-pod/models-v1'),REME_TRACE=str(dest/'python.jsonl'),
             LANG='en_US.UTF-8')
    used=resource.getrusage(resource.RUSAGE_CHILDREN)
    darwin=sys.platform=='darwin'
    if darwin:
        libproc=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True)
    physical={}
    start=time.monotonic()
    with (dest/'rows.jsonl').open('x') as raw,(dest/'errors.txt').open('x') as err:
        proc=subprocess.Popen([node,scripts/'experiment.mjs',engine,lab,source],cwd=tmp,env=env,
                              stdin=subprocess.PIPE,stdout=raw,stderr=err)
        proc.stdin.write(stream)
        proc.stdin.close()
        root=psutil.Process(proc.pid)
        samples=0; observed={}; peak=None; integral=0; last=start; missing=0; group='ri_phys_footprint' if darwin else 'USS'
        while proc.poll() is None:
            current=time.monotonic()
            if current-start>900:
                proc.terminate()
                raise TimeoutError('trial exceeded 900s')
            total=0
            try:
                children=[root]+root.children(recursive=True)
            except psutil.Error:
                children=[]
            for p in children:
                try:
                    c=p.cpu_times()
                    observed[p.pid]=1000*(c.user+c.system)
                    if darwin:
                        info=(ctypes.c_uint64*20)()
                        if libproc.proc_pid_rusage(p.pid,2,ctypes.byref(info))!=0:
                            missing+=1
                            continue
                        total+=info[9]
                        physical[p.pid]=(info[18],info[19])
                    else:
                        total+=p.memory_full_info().uss
                except (psutil.Error,AttributeError):
                    missing+=1
            if total>0:
                peak=max(total,peak or 0)
                integral+=total*(current-last)/1048576
            samples+=1
            last=current
            time.sleep(.025)
    elapsed=time.monotonic()-start
    after=resource.getrusage(resource.RUSAGE_CHILDREN)
    # Includes exited child processes for which wait() completed. USS samples are estimates.
    result=dict(engine=engine,split=split,attempt=int(index),status=proc.returncode,
                payloadSha=hashlib.sha256(stream).hexdigest(),durationMs=1000*elapsed,
                cpuMs=(after.ru_utime+after.ru_stime-used.ru_utime-used.ru_stime)*1000,
                childCpuSampleMs=sum(observed.values()),processesObserved=len(observed),samplingCount=samples,
                unavailableSamples=missing,accounting=group,peakBytes=peak,memoryMiBSeconds=integral if peak else None,
                sampledReadBytes=sum(x[0] for x in physical.values()) if physical else None,
                sampledWriteBytes=sum(x[1] for x in physical.values()) if physical else None,
                fsReadBlocks=after.ru_inblock-used.ru_inblock,fsWriteBlocks=after.ru_oublock-used.ru_oublock,
                swaps=after.ru_nswap-used.ru_nswap,platform=sys.platform)
    (dest/'process.json').write_text(json.dumps(result,indent=2)+'\n')
    print(json.dumps(result),flush=True)
    sys.exit(proc.returncode)
