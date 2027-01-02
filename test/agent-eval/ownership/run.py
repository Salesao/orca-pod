"""F09. Run a cost series in private work trees, never in the current repository."""
from pathlib import Path
import ctypes
import os
import hashlib
import json
import psutil
import resource
import subprocess
import sys
import tempfile
import time

src = Path(__file__).resolve().parent
arms = ['new-basic','v15-basic','migrate-basic','new-local','v15-local','migrate-local','code','R','Q0','Q1']
orders = [arms, arms[::-1], arms[5:]+arms[:5]]
assert sys.platform == 'darwin'
libproc = ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True)
scale = (ctypes.c_uint32*2)()
assert ctypes.CDLL(None).mach_timebase_info(ctypes.byref(scale))==0
ms_per_tick = scale[0]/scale[1]/1e6

def descendants(pid):
    remaining = [pid]
    seen = set()
    while remaining:
        current = remaining.pop()
        if current in seen:
            continue
        seen.add(current)
        children = (ctypes.c_int*512)()
        n = libproc.proc_listchildpids(current,ctypes.byref(children),ctypes.sizeof(children))
        assert n < len(children)
        remaining.extend(p for p in children[:max(n,0)] if p>0)
    return seen

sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()

def run(name, seq, dest, stream, lab, size):
    dest.mkdir()
    with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
        env = dict(HOME=temp,USERPROFILE=temp,TMPDIR=temp,XDG_CACHE_HOME=temp,PATH=os.environ['PATH'],
                   ORCA_SESSION_ID='trial',ORCA_MODEL_HOME=str(lab/'home/.orca-pod/models-v1'),
                   REME_TRACE=str(dest/'python.jsonl'),LANG='en_US.UTF-8',HF_HUB_OFFLINE='1',
                   TRANSFORMERS_OFFLINE='1',DO_NOT_TRACK='1',PYTHONDONTWRITEBYTECODE='1')
        with (dest/'rows.jsonl').open('x') as raw,(dest/'errors.txt').open('x') as err, (dest/'samples.jsonl').open('x') as sm:
            usage = resource.getrusage(resource.RUSAGE_CHILDREN)
            sample_cpu = time.process_time()
            start = time.monotonic()
            epoch = time.time()*1000
            proc = subprocess.Popen(['node',src/'project.mjs',lab,name,str(size)],cwd=temp,env=env,
                                    stdin=subprocess.PIPE,stdout=raw,stderr=err)
            root = psutil.Process(proc.pid)
            proc.stdin.write(stream)
            proc.stdin.close()
            observed, physical, live, proc_names = {}, {}, {}, {}
            peak = integral = misses = 0
            last = start
            while proc.poll() is None:
                now = time.monotonic()
                if now-start>900:
                    proc.terminate()
                    raise TimeoutError('trial exceeded 900s')
                try:
                    for pid in descendants(root.pid):
                        if pid not in live:
                            live[pid] = psutil.Process(pid)
                except psutil.Error:
                    pass
                total = 0
                for pid,p in list(live.items()):
                    info = (ctypes.c_uint64*20)()
                    try:
                        if not p.is_running() or libproc.proc_pid_rusage(pid,2,ctypes.byref(info))!=0:
                            del live[pid]
                            continue
                        if pid not in proc_names:
                            proc_names[pid] = p.name()
                        total += info[9]
                        physical[pid] = info[18],info[19]
                        observed[pid] = (info[2]+info[3])*ms_per_tick
                    except psutil.Error:
                        misses += 1
                peak = max(total,peak)
                integral += total*(now-last)/1048576
                row = dict(at=time.time()*1000,wallMs=(now-start)*1000,footprint=total,peak=peak,
                           mibSeconds=integral,sampledCpuMs=sum(observed.values()),processes=len(live),
                           io=[sum(v[j] for v in physical.values()) for j in (0,1)])
                print(json.dumps(row),file=sm)
                last = now
                time.sleep(.018)
            after = resource.getrusage(resource.RUSAGE_CHILDREN)
            summary = dict(row,wallMs=(time.monotonic()-start)*1000,start=epoch,name=name,seq=seq,size=size,
                           returncode=proc.returncode,misses=misses,pids=proc_names,cpuByPid=observed,
                           waitedCpuMs=1000*(after.ru_utime+after.ru_stime-usage.ru_utime-usage.ru_stime),
                           harnessCpuMs=1000*(time.process_time()-sample_cpu))
            (dest/'process.json').write_text(json.dumps(summary,indent=2))
    print(name, seq, round(summary['wallMs']/1000,1), proc.returncode, flush=True)
    if proc.returncode:
        print((dest/'errors.txt').read_text()[-1200:],flush=True)
    return proc.returncode == 0

def main():
    lab, root = [Path(p).resolve() for p in sys.argv[1:3]]
    split, label = sys.argv[3:5]
    assert split in ('main','pilot') and Path(label).name==label
    out = root/label
    out.mkdir()
    size = 10 if split=='pilot' else 100
    queue = orders if split=='main' else [sys.argv[5:] or arms]
    assert all(set(q)<=set(arms) for q in queue)
    data = root/'inputs/work'/(split+'.json')
    freeze = dict(split=split,size=size,orders=queue,work=sha(data),
        scripts={p.name:sha(p) for p in [*src.glob('*.py'),*src.glob('*.mjs'),lab/'bench/adapter.mjs',lab/'bench/worker.py']},
        weights={p.name:sha(p) for p in (lab/'inference/model').glob('*.safetensors')},
        tokensPerCall=3,contextBytes=1024,temperature=0,model='Qwen2.5-Coder-3B-Instruct-4bit',
        endpoint='all tests pass, all role tokens per success',margin=-.02,ratio=.80,
        pairing='ten policy histories, paired resampling 10000, repeats nested, not independent projects',
        checkpoints=[1,10,100],seed=26350419)
    (out/'protocol.json').write_text(json.dumps(freeze,indent=2))
    ok = True
    for i,order in enumerate(queue,1):
        for arm in order:
            success = run(arm,i,out/f'{i}-{arm}',data.read_bytes(),lab,size)
            if not success and split=='main':
                raise RuntimeError(arm)
            ok &= success
    sys.exit(0 if ok else 1)

if __name__ == '__main__':
    main()
