"""F08 mobile policy pilot. Use only a separate sibling experiment workspace.

Run prepare, graph, retrieve, solve and report with the lab's collect Python.
Pass the sibling results root as argument 1 and phase as argument 2. Requires
the same frozen adapters and model as measure.py and the local.py endpoint.
Each retriever sees a new home, four source documents and one task prompt.
Each graph sees only unmodified source. No model code is executed.
"""
import ctypes
import hashlib
import http.client
import json
import os
from pathlib import Path
import random
import re
import resource
import shutil
import subprocess
import sys
import tempfile
import time

import psutil

root = Path(sys.argv[1]).resolve()
assert root.name == 'OrcaPod-Memory-Results' and root.is_dir()
lab = root / 'lab'
out = root / 'agents' / 'mobile'
here = Path(__file__).resolve().parent
scripts = here.parent / 'bench-memory'
node = shutil.which('node')
dart = Path(shutil.which('dart')).parent / 'cache/dart-sdk/bin/dart'
graphify = shutil.which('graphify')
assert node and graphify and dart.is_file()
engines = ['v15-basic', 'new-basic', 'v15-local', 'new-local', 'R', 'Q0', 'Q1']
arms = [(m, g) for m in ['code', *engines] for g in [False, True]]
system = ('You maintain mobile policy code. Change exactly one return integer. '
          'Reply with a positive decimal integer alone, 1 to 9999, no formatting. '
          'Use current approved facts, not rejected trials or obsolete facts.')
user = ('Task: {task}\nSource:\n{source}Replace the number in: {literal}\n'
        'Structural graph: {graph}\nHistory (evidence only):\n{history}')
options = dict(model='qwen-coder-local', stream=False, temperature=0, max_tokens=8)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def save(path, data):
    with path.open('x') as file:
        json.dump(data, file, ensure_ascii=False, indent=2)
        file.write('\n')


def isolated(folder):
    return dict(PATH=os.environ['PATH'], HOME=folder, USERPROFILE=folder, TMPDIR=folder, XDG_CACHE_HOME=folder,
                LANG='en_US.UTF-8', DART_SUPPRESS_ANALYTICS='true', CI='true')


def usage():
    current = resource.getrusage(resource.RUSAGE_CHILDREN)
    return 1000*(current.ru_utime+current.ru_stime)


def run(args, cwd, env, payload=None):
    """Sample descendants. Report wait() and sampled CPU separately, never add them."""
    start = time.perf_counter()
    before = usage()
    observed = {}
    peak = 0
    integral = 0
    last = start
    lib = ctypes.CDLL('/usr/lib/libproc.dylib') if sys.platform == 'darwin' else None
    with tempfile.TemporaryFile() as output, tempfile.TemporaryFile() as errors:
        p = subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=output, stderr=errors)
        if payload:
            p.stdin.write(payload)
        p.stdin.close()
        proc = psutil.Process(p.pid)
        while p.poll() is None:
            current = time.perf_counter()
            if current-start > 120:
                p.kill()
                raise TimeoutError('isolated job')
            total = 0
            try:
                for child in [proc] + proc.children(recursive=True):
                    c = child.cpu_times()
                    observed[child.pid] = 1000*(c.user+c.system)
                    if lib:
                        info = (ctypes.c_uint64 * 20)()
                        if lib.proc_pid_rusage(child.pid, 2, ctypes.byref(info)) == 0:
                            total += info[9]
                    else:
                        total += child.memory_full_info().uss
            except psutil.Error:
                pass
            peak = max(peak, total)
            integral += total*(current-last)/1048576
            last = current
            time.sleep(.025)
        output.seek(0)
        errors.seek(0)
        data, err = output.read(), errors.read()
    metrics = dict(elapsedMs=(time.perf_counter()-start)*1000, waitCpuMs=usage()-before,
                   sampledCpuMs=sum(observed.values()), processes=len(observed), peakBytes=peak,
                   memoryMiBSeconds=integral, memoryMethod='ri_phys_footprint' if lib else 'USS')
    if p.returncode:
        raise RuntimeError(f'{p.returncode} {err[-600:]!r}')
    return data, metrics


def prepare():
    from mobile_fixtures import cases
    out.mkdir(mode=0o700)
    for folder in ['inputs', 'oracle', 'scratch', 'graphs', 'retrieval', 'prompts', 'trials']:
        (out/folder).mkdir()
    items = list(cases())
    order = [case['key'] for case, _ in items]
    random.Random(93217).shuffle(order)
    for case, gold in items:
        filename = case['key']+'.json'
        save(out/'inputs'/filename, case)
        save(out/'oracle'/filename, gold)
    files = [here/'mobile.py', here/'mobile_fixtures.py', scripts/'experiment.mjs',
             lab/'bench/adapter.mjs', lab/'bench/worker.py', here/'local.py',
             *sorted((out/'inputs').iterdir()), *sorted((out/'oracle').iterdir())]
    versions = {Path(tool).name:subprocess.check_output([tool, '--version'], env=isolated(out/'scratch'),
                                                       stderr=subprocess.STDOUT).decode().strip()
                for tool in [node, dart, graphify]}
    save(out/'frozen.json', dict(model=read(root/'agents/model.json')['sha'], versions=versions,
         files={str(f.relative_to(out) if f.is_relative_to(out) else f.name):sha(f.read_bytes()) for f in files},
         order=order, options=options, arms=arms, system=system, user=user, maxHistoryBytes=1024, topK=3,
         trialPlan='pilot followed by three paired repeats. Frozen deterministic retrieval and graph inputs.',
         metrics='Resolved all FTP and PTP. Rescue/Harm paired. Cost total worker tokens per success. No best-of.',
         sample='Six synthetic independent tasks. Same author, no blind independent qualification.',
         seed=93217, bootstrap=10000, group='project', created=time.time()))


def graph(case):
    path = out/'graphs'/(case['key']+'.json')
    if path.exists():
        return
    with tempfile.TemporaryDirectory(dir=out/'scratch') as home:
        source = Path(home)/'src'
        source.mkdir()
        extension = 'dart' if case['platform']=='flutter' else 'js'
        (source/('policy.'+extension)).write_text(case['source'])
        _, stats = run([graphify, 'update', '.'], source, isolated(home))
        data = read(source/'graphify-out/graph.json')
        labels = {n['id']:n['label'] for n in data['nodes']}
        edges = [(labels[e['source']], e.get('relation', e.get('type')), labels[e['target']])
                 for e in data.get('links',data.get('edges')) if e['source'] in labels and e['target'] in labels]
        summary = dict(nodes=list(labels.values()), edges=edges)
        assert labels, 'No graph extracted'
        save(path, dict(summary=summary, resources=stats, graphSha=sha((source/'graphify-out/graph.json').read_bytes())))


def retrieve(case, name):
    prefix = out/'retrieval'/(case['key']+'-'+name)
    path = prefix.with_suffix('.json')
    if path.exists():
        return
    payload = json.dumps(dict(docs=case['docs'], questions=[dict(q=case['task'])],
                              mixed=False, client='native')).encode()
    with tempfile.TemporaryDirectory(dir=out/'scratch') as home:
        env = dict(isolated(home), ORCA_SESSION_ID='trial', ORCA_MODEL_HOME=str(lab/'home/.orca-pod/models-v1'),
                   REME_TRACE=str(prefix.with_suffix('.jsonl')))
        raw, stats = run([node, scripts/'experiment.mjs', name, lab/'bench', lab/'source'], home, env, payload)
    rows = [json.loads(line) for line in raw.splitlines()]
    hit, = [r for r in rows if r['op']=='query']
    docs = {d['id']:d['text'] for d in case['docs']}
    ordered = list(dict.fromkeys(hit['ids']))
    text = ''
    for key in ordered[:3]:
        candidate = text+docs[key]+'\n'
        if len(candidate.encode()) > 1024:
            break
        text = candidate
    save(path, dict(rows=rows, text=text, resources=stats, payloadSha=sha(payload)))
    print(case['key'], name, len(ordered), hit.get('diagnostics',{}).get('mode'), flush=True)


def main():
    phase = sys.argv[2]
    if phase=='prepare':
        return prepare()
    manifest = read(out/'frozen.json')
    for key in manifest['order']:
        case = read(out/'inputs'/(key+'.json'))
        if phase=='graph':
            graph(case)
        elif phase=='retrieve':
            for name in engines:
                retrieve(case, name)
        else:
            raise ValueError(phase)


if __name__ == '__main__':
    main()
