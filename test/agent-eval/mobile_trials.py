"""Generate one integer per independent trial and use only trusted Dart/JS code as tests."""
import concurrent.futures
import http.client
import json
from pathlib import Path
import random
import re
import subprocess
import sys
import tempfile
import time

import psutil
from mobile import (arms, dart, isolated, node, options, out, read, run,
                    save, sha, system, user)

frozen = read(out/'frozen.json')
assert [list(a) for a in arms] == frozen['arms']
assert (options, user, system) == (frozen['options'], frozen['user'], frozen['system'])
for filename, digest in frozen['files'].items():
    if filename.startswith(('inputs/', 'oracle/')):
        assert sha((out/filename).read_bytes()) == digest


def evaluate(case, value):
    """The untrusted response is never interpolated. Only a parsed, re-serialized int enters a patch."""
    oracle = read(out/'oracle'/(case['key']+'.json'))
    code = case['source']
    if value is not None:
        assert type(value) is int and 1 <= value <= 9999
        code = code.replace(case['literal'], 'return '+str(value)+';')
    is_dart = case['platform']=='flutter'
    predicates = [call+' == '+str(num) for call, num in oracle['ftp']+oracle['ptp']]
    checks = '['+', '.join(predicates)+']'
    harness = ('\nvoid main() { print('+checks+'); }\n' if is_dart else
               '\nconsole.log(JSON.stringify('+checks+'));\n')
    with tempfile.TemporaryDirectory(dir=out/'scratch') as home:
        target = Path(home)/('test.dart' if is_dart else 'test.mjs')
        target.write_text(code+harness)
        args = [dart, '--disable-dart-dev', target] if is_dart else [node, target]
        stdout, metrics = run(args, home, isolated(home))
    result = json.loads(stdout)
    assert len(result)==len(predicates) and all(type(x) is bool for x in result)
    cut = len(oracle['ftp'])
    return dict(ftp=result[:cut], ptp=result[cut:], resolved=all(result), resources=metrics)


def preflight():
    checks = {}
    for key in frozen['order']:
        case = read(out/'inputs'/(key+'.json'))
        base = evaluate(case, None)
        assert not any(base['ftp']) and all(base['ptp'])
        positive = evaluate(case, read(out/'oracle'/(key+'.json'))['expected'])
        assert positive['resolved']
        checks[key] = dict(base=base, positive=positive)
    save(out/'test-calibration.json', checks)


def prompt(case, memory, graph):
    key = case['key']
    summary = json.dumps(read(out/'graphs'/(key+'.json'))['summary'], separators=(',', ':')) if graph else 'none'
    history = read(out/'retrieval'/(key+'-'+memory+'.json'))['text'] if memory!='code' else ''
    assert len(history.encode()) <= frozen['maxHistoryBytes']
    message = user.format(task=case['task'], source=case['source'], literal=case['literal'],
                          graph=summary, history=history or 'none')
    return dict(**options, messages=[dict(role='system', content=system),dict(role='user', content=message)])


def freeze_prompts():
    assert (out/'test-calibration.json').is_file()
    hashes = {}
    for key in frozen['order']:
        case = read(out/'inputs'/(key+'.json'))
        for m,g in arms:
            path = out/'prompts'/f'{key}-{m}-{int(g)}.json'
            if not path.exists():
                save(path, prompt(case, m, g))
            hashes[path.name] = sha(path.read_bytes())
    save(out/'prompts.lock', dict(trialCode=sha(Path(__file__).read_bytes()), hashes=hashes, created=time.time()))


def solve(path, proc):
    connection = http.client.HTTPConnection('127.0.0.1', 48673, timeout=120)
    start = time.perf_counter()
    before = proc.cpu_times()
    try:
        connection.request('POST', '/v1/chat/completions', path.read_bytes(),
                           {'Content-Type':'application/json', 'Authorization':'Bearer local-benchmark'})
        reply = connection.getresponse()
        data = json.loads(reply.read())
        assert reply.status == 200 and data['model']==options['model']
        raw = data['choices'][0]['message']['content'] or ''
        after = proc.cpu_times()
        usage = data['usage']
        assert usage['total_tokens']==usage['prompt_tokens']+usage['completion_tokens']
        return dict(raw=raw, literal=int(raw.strip()) if re.fullmatch(r'[1-9][0-9]{0,3}',raw.strip()) else None,
                    usage=usage, serverCpuDuringRequestMs=1000*(after.user+after.system-before.user-before.system),
                    serverRss=proc.memory_info().rss, elapsedMs=(time.perf_counter()-start)*1000)
    finally:
        connection.close()


def judge(case, path, result):
    if result['literal'] is None:
        score = dict(resolved=False, reason='invalid integer')
    else:
        score = evaluate(case, result['literal'])
    save(path, score)


def trials():
    lock = read(out/'prompts.lock')
    assert lock['trialCode']==sha(Path(__file__).read_bytes())
    pid = int(subprocess.check_output(['lsof', '-nP', '-iTCP:48673', '-sTCP:LISTEN', '-t']))
    proc = psutil.Process(pid)
    for repeat in range(4):
        if repeat == 1:
            assert len(list((out/'trials').glob('0-*.score'))) == len(arms)*6
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            scores = []
            for key in frozen['order']:
                case = read(out/'inputs'/(key+'.json'))
                order = list(arms)
                random.Random(f'93217/{repeat}/{key}').shuffle(order)
                for memory, graph in order:
                    path = out/'prompts'/f'{key}-{memory}-{int(graph)}.json'
                    assert lock['hashes'][path.name]==sha(path.read_bytes())
                    trial = out/'trials'/(str(repeat)+'-'+path.name)
                    if not trial.exists():
                        result = solve(path, proc)
                        save(trial, dict(repeat=repeat, project=key, memory=memory, graph=graph, **result))
                    score = trial.with_suffix('.score')
                    if not score.exists():
                        scores.append(pool.submit(judge, case, score, read(trial)))
                print(f'completed round {repeat}, project {key}', flush=True)
            for future in scores:
                future.result()


if __name__ == '__main__':
    dict(calibrate=preflight, freeze=freeze_prompts, solve=trials)[sys.argv[2]]()
