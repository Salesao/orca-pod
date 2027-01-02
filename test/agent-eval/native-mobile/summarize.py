"""Audit all retained evidence, then emit paired scores without further model calls."""
import ast
import itertools
import json
import random
import sys
from statistics import median

from driver import (arms, engines, here, lab, out, read, sha, scripts, messages)
from expressions import parse
from widgets import patch, truth


def check_inputs(plan):
    lock = read(out / 'prompts.lock')
    assert plan['arms'] == [list(pair) for pair in arms] and plan['graphify'] == '0.9.139'
    for name, digest in {**plan['manifests'], **lock['inputs']}.items():
        assert sha((out / name).read_bytes()) == digest, name
    for name, digest in lock['files'].items():
        folders = [here, here.parent, scripts, lab / 'bench', out / 'locks']
        assert any((folder / name).is_file() and sha((folder / name).read_bytes()) == digest
                   for folder in folders), name
    assert len(lock['hashes']) == 96
    cases = {}
    evidence = {}
    timings = {name: [] for name in ['graph', *engines]}
    for key in plan['order']:
        case = cases[key] = read(out / 'inputs' / (key + '.json'))
        evidence[key] = {}
        graph = read(out / 'graphs' / (key + '.json'))
        assert graph['nodes'] and graph['edges'] and graph['summary']['edges']
        timings['graph'].append(graph['resources'])
        docs = {doc['id']: doc['text'] for doc in case['docs']}
        payload = dict(docs=case['docs'], questions=[dict(q=case['task'])], mixed=False, client='native')
        for name in engines:
            path = out / 'retrieval' / f'{key}-{name}.json'
            data = read(path)
            assert sha(json.dumps(payload).encode()) == data['payloadSha']
            build, query, disk = data['rows']
            assert build['op'] == 'build' and build['indexed'] == len(docs) == 4
            assert query['op'] == 'query' and disk['op'] == 'disk'
            ids = list(dict.fromkeys(query['ids']))[:3]
            text = ''.join(docs[doc] + '\n' for doc in ids)
            assert data['text'] == text and len(text.encode()) <= 1024
            evidence[key][name] = dict(ids=ids, bytes=len(text.encode()),
                                         approved='Approved ' in text)
            stats = dict(**data['resources'], buildMs=build['ms'], queryMs=query['ms'])
            timings[name].append(stats)
            if name in ('R', 'Q0', 'Q1'):
                assert build['version'] == ('0.5.0' if name == 'R' else '0.4.2.0')
                if name == 'Q1':
                    trace = [json.loads(line) for line in path.with_suffix('.jsonl').read_text().splitlines()]
                    model, = [r for r in trace if r['op'] == 'model']
                    search, = [r for r in trace if r['op'] == 'search']
                    assert model['dimensions'] == 384 and search['embedded'] == 1
                    assert model['device'] == 'cpu' and build['vectors'] == 4
            else:
                local = name.endswith('-local')
                assert query['diagnostics']['encoded'] == int(local)
                assert build['diagnostics']['encoded'] == 4 * int(local)
        for name, graph in arms:
            path = out / 'prompts' / f'{key}-{name}-{int(graph)}.json'
            assert sha(path.read_bytes()) == lock['hashes'][path.name]
            assert messages(case, name, graph) == read(path)
    resources = {}
    for mode, rows in timings.items():
        resources[mode] = dict(n=len(rows), totalMs=sum(r['elapsedMs'] for r in rows),
                               medianMs=median(r['elapsedMs'] for r in rows),
                               waitCpuMs=sum(r['waitCpuMs'] for r in rows),
                               sampledCpuMs=sum(r['sampledCpuMs'] for r in rows),
                               maxPeakMiB=max(r['peakBytes'] for r in rows) / 1048576,
                               memoryMiBSeconds=sum(r['memoryMiBSeconds'] for r in rows))
        if mode != 'graph':
            resources[mode].update(medianBuildMs=median(r['buildMs'] for r in rows),
                                   medianQueryMs=median(r['queryMs'] for r in rows))
    return cases, evidence, resources


def raw_tests(batch, framework):
    # Re-read the test runners' machine output rather than trusting summary counts.
    trials = {}
    if framework == 'flutter':
        ids = {}
        expected_failures = set()
        for line in (out / 'logs' / (batch + '-flutter.jsonl')).read_text().splitlines():
            if not line.startswith('{'):
                continue
            row = json.loads(line)
            if row.get('type') == 'testStart':
                ids[row['test']['id']] = row['test']['name']
            if 'TestFailure was thrown running a test' in row.get('message', ''):
                expected_failures.add(row['testID'])
            if row.get('type') == 'testDone':
                title = ids[row['testID']]
                if title.startswith('tr'):
                    assert not row['skipped'] and title not in trials
                    trials[title] = row['result'] == 'success'
                    assert trials[title] or row['testID'] in expected_failures, title
    else:
        results = read(out / 'logs' / (batch + '-jest.json'))
        assert not results['numRuntimeErrorTestSuites'] and len(results['testResults']) == 1
        for row in results['testResults'][0]['assertionResults']:
            assert row['title'] not in trials and row['status'] in ['passed', 'failed']
            trials[row['title']] = row['status'] == 'passed'
            if row['status'] == 'failed':
                assert row['failureMessages'] and all('Error: expect(' in msg for msg in row['failureMessages'])
    return trials


def truth_check(case, oracle, edit):
    # Independent check of behavior. Interpret only names and Boolean AST nodes.
    def value(text, fields, bits):
        expr = text.replace('&&', ' and ').replace('||', ' or ').replace('!', ' not ').strip()
        names = dict(zip(fields, bits))

        def visit(node):
            if isinstance(node, ast.Name):
                return names[node.id]
            if isinstance(node, ast.BoolOp) and isinstance(node.op, (ast.And, ast.Or)):
                fn = all if isinstance(node.op, ast.And) else any
                return fn(visit(child) for child in node.values)
            if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
                return not visit(node.operand)
            raise ValueError('invalid AST')

        return visit(ast.parse(expr, mode='eval').body)

    rows, sample = truth(case, oracle)
    edit = edit or dict(guard=case['oldGuard'], state=case['oldState'])
    can_tap = value(edit['guard'], case['inputs'], sample)
    tests = dict(guard=True, state=can_tap, preserved=can_tap)
    for name in ['guard', 'state']:
        fields = case['inputs' if name == 'guard' else 'events']
        for bits, expected, changed in rows[name]:
            if value(edit[name], fields, bits) != expected:
                tests[name if changed else 'preserved'] = False
    return tuple(tests.values())


def check_batch(batch, cases):
    calibration = batch == 'calibration'
    checks = read(out / 'checks' / (batch + '.json'))
    assert checks['passed'] and len(checks['scores']) == (24 if calibration else 96)
    audit = {}
    for resource in checks['resources']:
        framework = resource['framework']
        widget = framework == 'flutter'
        directory = out / 'lab' / ('widgets' if widget else 'rn') / 'test' / batch
        suite = directory / ('trial_test.dart' if widget else 'trial.test.js')
        assert sha(suite.read_bytes()) == resource['suiteSha']
        tests = raw_tests(batch, framework)
        assert len(tests) == resource['testGroups'] == (36 if calibration else 144)
        assert sum(tests.values()) == resource['passed']
        offset = 0
        for key, case in cases.items():
            if case['framework'] != framework:
                continue
            oracle = read(out / 'oracle' / (key + '.json'))
            rows, sample = truth(case, oracle)
            assert sample and all(any(diff for _, _, diff in entries) for entries in rows.values())
            for mode in (['base', 'policy', 'view', 'both'] if calibration else arms):
                if calibration:
                    tag = key + '-' + mode
                    want = (mode in ('policy', 'both'), mode in ('view', 'both'), True)
                    edit = dict(guard=oracle['guard'] if want[0] else case['oldGuard'],
                                state=oracle['state'] if want[1] else case['oldState'])
                else:
                    repeat = int(batch.split('-')[-1])
                    name, graph = mode
                    tag = f'{repeat}-{key}-{name}-{int(graph)}'
                    entry = read(out / 'trials' / (tag + '.json'))
                    assert (key, name, graph, repeat) == tuple(entry[x] for x in ('key', 'memory', 'graph', 'repeat'))
                    edit = parse(entry['text'], case)
                    assert edit == entry['parsed']
                    usage = entry['usage']
                    assert usage['total_tokens'] == usage['prompt_tokens'] + usage['completion_tokens']
                token = 'tr' + str(offset)
                offset += 1
                score = checks['scores'][tag]
                values = tuple(tests[token + '_' + k] for k in ('guard', 'state', 'preserved'))
                assert all(score[k] == v for k, v in zip(('guard', 'state', 'preserved'), values))
                assert score['resolved'] == all(values)
                assert values == truth_check(case, oracle, edit), (tag, values, edit)
                if calibration:
                    assert values == want
                else:
                    assert not score['resolved'] or (edit and score['changed'] == 2)
                    audit[mode, repeat, key] = dict(**score, **entry)
                for filename, code in patch(case, edit).items():
                    assert (directory / token / filename).read_text() == code
                    assert score['hashes'][filename] == sha(code.encode())
    return audit, checks['resources']


def price(rows):
    passed = sum(r['resolved'] for r in rows)
    inbound = sum(r['usage']['prompt_tokens'] for r in rows)
    outbound = sum(r['usage']['completion_tokens'] for r in rows)
    return dict(n=len(rows), resolved=passed, prompt=inbound, completion=outbound,
                total=inbound + outbound, tokensPerSuccess=(inbound + outbound) / passed if passed else None,
                requestMs=sum(r['ms'] for r in rows))


def label(mode):
    return mode[0] + ('+G' if mode[1] else '')


def paired(first, second, repeats, keys, draws):
    pairs = [(r, k, first[r, k]['resolved'], second[r, k]['resolved']) for k in keys for r in repeats]
    rescue = [f'{r}-{k}' for r, k, a, b in pairs if not a and b]
    harm = [f'{r}-{k}' for r, k, a, b in pairs if a and not b]
    diffs = [sum(second[r, k]['resolved'] - first[r, k]['resolved'] for r in repeats) for k in keys]
    assert sum(diffs) == len(rescue) - len(harm)
    distribution = sorted(100 * sum(diffs[ix] for ix in sample) / len(pairs) for sample in draws)
    return dict(n=len(pairs), rescue=len(rescue), harm=len(harm), gained=rescue, lost=harm,
                deltaPP=100 * sum(diffs) / len(pairs), paired95PP=[distribution[249], distribution[9749]])


def token_crossing(baseline, candidate, count):
    # Descriptive only. Require no lost successes and strictly fewer tokens per
    # success at every remaining prefix. Undefined costs preclude a crossing.
    b = list(itertools.islice(itertools.cycle(baseline), count))
    c = list(itertools.islice(itertools.cycle(candidate), count))
    onset = None
    for end in range(count, 0, -1):
        first, second = price(b[:end]), price(c[:end])
        if not (first['resolved'] and second['resolved'] >= first['resolved'] and
                second['tokensPerSuccess'] < first['tokensPerSuccess']):
            break
        onset = end
    return onset


def summarize(cases, audit, repeats):
    rng = random.Random(737013)
    keys = list(cases)
    draws = [rng.choices(range(len(keys)), k=len(keys)) for _ in range(10000)]
    groups = {mode: {(r, k): audit[mode, r, k] for r in repeats for k in keys} for mode in arms}
    data = {}
    for mode, trials in groups.items():
        rows = list(trials.values())
        costs = price(rows)
        costs['rounds'] = [price([trials[r, k] for k in keys]) for r in repeats]
        costs['groups'] = {field: sum(row[field] for row in rows) for field in ('guard', 'state', 'preserved')}
        costs['malformed'] = sum(r['parsed'] is None for r in rows)
        costs['responsesChanged'] = sum(len({trials[r, k]['text'] for r in repeats}) > 1 for k in keys)
        costs['resolvedChanged'] = sum(len({trials[r, k]['resolved'] for r in repeats}) > 1 for k in keys)
        costs['byCase'] = {k: sum(trials[r, k]['resolved'] for r in repeats) for k in keys}
        for field in ('framework', 'condition'):
            costs[field] = {name: price([r for r in rows if cases[r['key']][field] == name])
                            for name in sorted({item[field] for item in cases.values()})}
        scores = list(costs['byCase'].values())
        bootstrap = sorted(100 * sum(scores[i] for i in sample) / len(rows) for sample in draws)
        costs['resolved95Percent'] = [bootstrap[249], bootstrap[9749]]
        costs['comparisons'] = {label(other): paired(results, trials, repeats, keys, draws)
                                for other, results in groups.items()
                                if mode[1] == other[1] or mode[0] == other[0]}
        if len(repeats) > 1:
            costs['horizons'] = {h: price(list(itertools.islice(itertools.cycle(rows), h))) for h in [1, 10, 18, 100]}
            for other, baseline in groups.items():
                if mode[1] == other[1] and mode != other:
                    costs['comparisons'][label(other)]['descriptiveTokenCrossing'] = {
                        h: token_crossing(baseline.values(), rows, h) for h in [18, 100]}
        data[label(mode)] = costs
    return data


def main():
    plan = read(out / 'frozen.json')
    cases, history, resources = check_inputs(plan)
    _, calibration = check_batch('calibration', cases)
    result = dict(order=list(cases), graphify=plan['graphify'], sources=history, resources=resources,
                  calibration=calibration, widgets=[])
    audit = {}
    pilot = '--pilot' in sys.argv
    for repeat in range(1 if pilot else 4):
        rows, tests = check_batch('round-' + str(repeat), cases)
        audit.update(rows)
        result['widgets'].extend(tests)
    assert len(audit) == (96 if pilot else 384)
    result['allAttempts'] = price(list(audit.values()))
    result['pilot'] = summarize(cases, audit, [0])
    if not pilot:
        result['repeats'] = summarize(cases, audit, [1, 2, 3])
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
