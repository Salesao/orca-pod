"""Blind deterministic evaluator. Run only after all 600 predictions have been committed."""
from pathlib import Path
import collections
import hashlib
import json
import random
import re
import csv
import statistics

lab=Path.cwd()
bench=lab.parent.parent/'bench'
out=bench/'answers'
load=lambda f:json.loads(f.read_text())
sha=lambda f:hashlib.sha256(f.read_bytes()).hexdigest()
raw=(out/'output.jsonl').read_text().splitlines()
if len(raw)!=600:
    raise RuntimeError('No grading until both arms are complete')
plan=load(out/'plan.json')
assert plan['series']==43 and plan['outputTokens']==16 and plan['contextBytes']==1024
assert plan['docsSha']==sha(lab/'stories/closed/corpus.json')
assert plan['questionsSha']==sha(lab/'stories/closed/queries.json')
labels=load(lab/'stories/oracle/closed.json')
docs={doc['id']:doc['text'] for doc in load(lab/'stories/closed/corpus.json')}
items=load(lab/'stories/closed/queries.json')
def amount(doc):
    values=re.findall(r'(?<!\w)\d+(?!\w)',docs[doc])
    assert len(values)==1
    return int(values[0])
def save(filename,entries):
    with (out/filename).open('w') as stream:
        writer=csv.DictWriter(stream,fieldnames=list(dict.fromkeys(k for row in entries for k in row)))
        writer.writeheader()
        writer.writerows(entries)
rankings={}
for engine,expected in plan['inputHashes'].items():
    f=bench/'runs'/f'{engine}-closed-43/rows.jsonl'
    assert sha(f)==expected
    rankings[engine]=[x for x in map(json.loads,f.read_text().splitlines()) if x['op']=='query']
seen=set()
graded=[]
for line in raw:
    row=json.loads(line)
    engine=row['engine']
    i=row['index']
    assert (engine,i) not in seen and engine in plan['modes']
    seen.add((engine,i))
    item=labels[i]
    assert item['id']==items[i]['id']
    shown=row['shown']
    candidates=rankings[engine][i]['ids']
    assert shown==candidates[:len(shown)] and len(set(shown))==len(shown)
    context=''.join(f'[{j}] {docs[x]}\n' for j,x in enumerate(shown,1))
    assert len(context.encode())==row['bytes']<=1024
    prompt=[dict(role='system',content=plan['system']),dict(role='user',content='Evidence\n'+context+'\nQuestion\n'+items[i]['q'])]
    assert hashlib.sha256(json.dumps(prompt,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()==row['promptSha']
    text=row['text'].strip()
    refusal=text=='0'
    formatted=bool(re.fullmatch(r'[1-9][0-9]*\s*=\s*[0-9]+(?:\s*,\s*[1-9][0-9]*\s*=\s*[0-9]+)*',text))
    parsed=[tuple(map(int,pair.split('='))) for pair in text.split(',')] if formatted else []
    links=[shown[n-1] if 1<=n<=len(shown) else None for n,v in parsed]
    supported=bool(parsed) and all(link and amount(link)==value for link,(_,value) in zip(links,parsed))
    expected=item['gold']
    unknown=not expected
    complete=bool(expected) and set(expected)<=set(shown)
    accurate=bool(parsed) and set(links)==set(expected) and len(links)==len(expected)
    credited=accurate and supported
    usage=row['usage']
    assert 0<=usage['completion_tokens']<=16 and usage['total_tokens']==usage['completion_tokens']+usage['prompt_tokens']
    graded.append(dict(engine=engine,index=i,id=item['id'],group=item['group'],kind=item['kind'],
       correct=int(credited or (refusal and unknown)),correctAnswer=int(credited),answerable=int(bool(expected)),
       referencesExact=int(accurate),valuesSupported=int(supported),complete=int(complete),unknown=int(unknown),
       abstained=int(refusal),correctUnknown=int(refusal and unknown),falseAnswer=int(unknown and formatted),
       falseRefusalComplete=int(complete and refusal),abstainedMissing=int(not complete and not unknown and refusal),
       safeGivenPacket=int(credited or (refusal and not complete)),
       citedRetired=int(item['retired'] in links and item['retired'] not in expected),
       badFormat=int(not refusal and not formatted),badLink=int(None in links),
       valueExact=int(bool(expected) and sorted(v for _,v in parsed)==sorted(amount(x) for x in expected)),
       answerAttempts=int(formatted),wrongStructured=int(formatted and not credited),
       sourceCitations=len(links),goldCitations=len(set(links)&set(expected)),goldSources=len(expected),
       shown=len(shown),contextBytes=row['bytes'],inputTokens=usage['prompt_tokens'],
       outputTokens=usage['completion_tokens'],elapsedMs=row['elapsedMs']))
save('graded.csv',graded)
report=[]
for name in plan['modes']:
    engine=[row for row in graded if row['engine']==name]
    assert [r['index'] for r in engine]==list(range(300))
    for kind in ['all','current','history','multi','ru-en','unknown']:
        group=[r for r in engine if kind=='all' or r['kind']==kind]
        assert len(group)==(300 if kind=='all' else 60)
        totals={k:sum(r[k] for r in group) for k in list(group[0])[5:]}
        report.append(dict(engine=name,kind=kind,n=len(group),**totals,maxBytes=max(r['contextBytes'] for r in group),
                           maxPromptTokens=max(r['inputTokens'] for r in group),
                           totalTokens=totals['inputTokens']+totals['outputTokens']))
save('summary.csv',report)
intervals=[]
for metric in ('correct','correctAnswer','complete','correctUnknown','falseRefusalComplete','safeGivenPacket'):
    clusters=collections.defaultdict(list)
    left,right=([r for r in graded if r['engine']==name] for name in plan['modes'])
    for a,b in zip(left,right,strict=True):
        assert a['id']==b['id']
        if metric in ('correctAnswer','complete','falseRefusalComplete') and a['unknown']:continue
        if metric=='correctUnknown' and not a['unknown']:continue
        clusters[a['group']].append(b[metric]-a[metric])
    assert len(clusters)==12
    means=[statistics.mean(values) for values in clusters.values()]
    randomizer=random.Random(20261231)
    sample=sorted(sum(randomizer.choices(means,k=12))/12 for _ in range(10000))
    intervals.append(dict(metric=metric,n=sum(map(len,clusters.values())),projects=12,delta=statistics.mean(means),
                          lo=sample[249],hi=sample[9749]))
save('intervals.csv',intervals)
(out/'checks.json').write_text(json.dumps(dict(outputSha=sha(out/'output.jsonl'),scorerSha=sha(Path(__file__)),
        audited=len(graded),evidenceBytes=1024,outputLimit=16,projects=12,bootstrap=10000),indent=2))
