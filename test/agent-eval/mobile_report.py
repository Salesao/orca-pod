"""Summarize synthetic policy trials. Group repeats by independent project."""
from collections import Counter
import itertools
from math import ceil
import random

from mobile import arms, out, read, save

manifest = read(out/'frozen.json')
order = manifest['order']
names = [m+('+graph' if g else '') for m,g in arms]
rows = {name:[] for name in names}
for repeat in range(4):
    for key in order:
        case = read(out/'inputs'/(key+'.json'))
        for name, (m,g) in zip(names,arms):
            file = out/'trials'/f'{repeat}-{key}-{m}-{int(g)}.json'
            trial = read(file)
            judge = read(file.with_suffix('.score'))
            assert trial['repeat']==repeat and trial['project']==key
            rows[name].append(dict(trial, score=int(judge['resolved']), checks=judge,
                                   platform=case['platform'], condition=case['condition']))


def total(series):
    return sum(t['usage']['total_tokens'] for t in series)


def wins(series):
    return sum(t['score'] for t in series)


def fees(series):
    good = wins(series)
    return dict(attempts=len(series), resolved=good, totalTokens=total(series),
                tokensPerSuccess=total(series)/good if good else None,
                inputTokens=sum(t['usage']['prompt_tokens'] for t in series),
                outputTokens=sum(t['usage']['completion_tokens'] for t in series),
                failedTokens=total(t for t in series if not t['score']))


def percentile(numbers,p):
    return sorted(numbers)[ceil(p*len(numbers))-1]


def interval(values):
    return [percentile(values,.025),percentile(values,.975)] if values else None


def distribution(numbers):
    return dict(total=sum(numbers),p50=percentile(numbers,.50),p95=percentile(numbers,.95))


def summary(name):
    all_runs = rows[name]
    seq = all_runs[6:]
    m,g = arms[names.index(name)]
    memory = [read(out/'retrieval'/f'{p}-{m}.json') for p in order] if m!='code' else []
    graphs = [read(out/'graphs'/f'{p}.json') for p in order] if g else []

    def op(name):
        vals = [r['ms'] for item in memory for r in item['rows'] if r['op']==name]
        return distribution(vals) if vals else None

    def process(items):
        if not items:
            return None
        return dict(elapsed=distribution([x['elapsedMs'] for x in items]), waitCpuMs=sum(x['waitCpuMs'] for x in items),
                    sampledCpuMs=sum(x['sampledCpuMs'] for x in items), peakBytes=max(x['peakBytes'] for x in items),
                    memoryMiBSeconds=sum(x['memoryMiBSeconds'] for x in items))

    varying = sum(len({x['literal'] for x in all_runs if x['project']==project})>1 for project in order)
    outcomes = {p:dict(success=wins([x for x in seq if x['project']==p]), responses=[
        x['literal'] for x in seq if x['project']==p]) for p in order}
    return dict(pilot=fees(all_runs[:6]), confirmed=fees(seq), allAttempts=fees(all_runs),
                horizons={str(n):dict(**fees(list(itertools.islice(itertools.cycle(seq), n))),
                                      projected=n>18) for n in (1,10,18,100)},
                grouped={k:fees([x for x in seq if k in (x['platform'],x['condition'])])
                         for k in ('flutter','react-native','useful','noisy','unnecessary')},
                realGraphBuild=process([i['resources'] for i in graphs]),
                retrievalOnce=process([i['resources'] for i in memory]), buildMs=op('build'),queryMs=op('query'),
                modelElapsedMs=distribution([x['elapsedMs'] for x in seq]),
                serverCpuDuringRequestMs=sum(x['serverCpuDuringRequestMs'] for x in seq),
                serverPeakRss=max(x['serverRss'] for x in seq),
                testRuns=process([x['checks']['resources'] for x in seq if 'resources' in x['checks']]),
                testTokens=0, varyingProjects=varying, results=outcomes)


rng = random.Random(manifest['seed'])
draws = [Counter(rng.choices(range(len(order)),k=len(order))) for _ in range(manifest['bootstrap'])]


def compare(name,base):
    a,b = rows[name][6:],rows[base][6:]
    rescue = sum(x['score'] > y['score'] for x,y in zip(a,b))
    harm = sum(x['score'] < y['score'] for x,y in zip(a,b))
    assert rescue-harm==wins(a)-wins(b)
    scores = []
    for project in order:
        x,y = ([v for v in sample if v['project']==project] for sample in (a,b))
        scores.append((wins(x), wins(y), total(x), total(y)))
    estimates, costs = [],[]
    for draw in draws:
        x,y,s,t = [sum(n*scores[i][j] for i,n in draw.items()) for j in range(4)]
        estimates.append((x-y)/18)
        if x and y:
            costs.append(s*y/(t*x))
    return dict(n=len(a),rescue=rescue,harm=harm,resolvedDelta=(wins(a)-wins(b))/len(a),ci95=interval(estimates),
                tokensPerSuccessRatio=total(a)*wins(b)/(total(b)*wins(a)) if wins(a) and wins(b) else None,
                ratioConditional95=interval(costs),zeroSuccessResamples=len(estimates)-len(costs))


def lifecycle(path):
    item = read(path)
    metrics = item['metrics']
    times = {key:distribution([r['ms'] for r in metrics if r['name']==key])
             for key in sorted({m['name'] for m in metrics if m['name']!='horizon'})}
    start = times[item['profile']]['total']
    return dict(stagesMs=times, metricsWithStartup=[
        dict(tasks=r['i'], elapsedMs=r['ms']+start, storageBytes=r['bytes']) for r in metrics if r['name']=='horizon'],
        totalProcessIncludingLegacyPreparation=item['resources'],
        verifiedBackups=sum(bool(m['verified']) for m in metrics if m['name']=='maintenance'),
        reads=sum(m['name']=='read' for m in metrics))


summary_table = {name:summary(name) for name in names}
pairs = {name:{base:compare(name,base) for base in names if name!=base} for name in names}
report = dict(confirmedProjects=6, repeats=3,pilotRuns=96,confirmedRuns=288,attempts=384,
              allWorkerTokens=sum(total(series) for series in rows.values()),
              summary=summary_table,pairs=pairs,lifecycle={
                  path.stem:lifecycle(path) for path in sorted(out.glob('lifecycle-*.json'))})
save(out/'summary.json',report)
for name in names:
    c = summary_table[name]['confirmed']
    print(name,c['resolved'],c['totalTokens'],c['tokensPerSuccess'])
