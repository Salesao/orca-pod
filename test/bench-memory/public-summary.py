"""Recompute public results, compare annotation revisions and check message budgets."""
from pathlib import Path
import collections
import itertools
import hashlib
import csv
import json
import statistics
import subprocess
import sys
import ijson
import pyarrow.parquet as pq

data=Path('datasets')
out=Path('../../bench/public').resolve()
summary=[]
def summarize(rows,keys,**labels):
    entry={**labels,'rows':len(rows)}
    for key in keys:
        values=[x[key] for x in rows if key in x and x[key] is not None]
        if values:
            entry[key]=statistics.mean(values)
            entry[key+'N']=len(values)
    summary.append(entry)
def read(file):
    return [json.loads(line) for line in file.open()]
def save(file,rows):
    with file.open('w') as stream:
        for record in rows:
            print(json.dumps(record,separators=(',',':')),file=stream)

def long():
    editions=['cleaned','reme_protocol','reme_cleaned']
    versions=[ijson.items((data/('longmemeval_s_'+tag+'.json')).open('rb'),'item') for tag in editions]
    counts=collections.Counter()
    old=[]
    for group,(a,b,c) in enumerate(zip(*versions,strict=True)):
        for field in ['question','question_type','question_date','question_id','haystack_session_ids','haystack_sessions','haystack_dates']:
            assert a[field]==b[field]==c[field]
        counts['groups']+=1
        counts['abs']+=a['question_id'].endswith('_abs')
        counts['protocolChanged']+=(a['answer']!=b['answer'] or a['answer_session_ids']!=b['answer_session_ids'])
        counts['protocolEmpty']+=not b['answer_session_ids']
        counts['latestChanged']+=(a['answer']!=c['answer'] or a['answer_session_ids']!=c['answer_session_ids'])
        counts['latestEmpty']+=not c['answer_session_ids']
        counts['revisionDelta']+=b['answer_session_ids']!=c['answer_session_ids']
        counts['removedReferences']+=len(b['answer_session_ids'])-len(c['answer_session_ids'])
        names=a['haystack_session_ids']
        assert all(names.count(id)==1 for id in b['answer_session_ids'])
        old.append([names.index(id) for id in b['answer_session_ids']])
    print(counts)
    (out/'annotations.json').write_text(json.dumps(counts,indent=2)+'\n')
    assert counts['groups']==500 and counts['abs']==30
    for engine in ['new-basic','v15-basic','R','Q0']:
        base=out/'main' if engine=='new-basic' else out
        results=read(base/f'long-{engine}.jsonl')
        assert len(results)==2000
        protocolRows=[]
        for protocol in ['all','asOf']:
            for split in ['original','corrected','pinned']:
                rows=[x for x in results if x['protocol']==protocol and x['split']==split]
                if split=='pinned':
                    for r in results:
                        if r['protocol']!=protocol or r['split']!='original':continue
                        gold=old[r['group']]
                        ids=r['ids']
                        metrics={}
                        if gold:
                            pos=next((i+1 for i,h in enumerate(ids) if h in gold),0)
                            metrics=dict(hit1=int(pos==1),hit5=int(0<pos<=5),hit8=int(0<pos<=8),mrr=1/pos if pos else 0,
                                         all5=int(set(gold)<=set(ids[:5])),recall5=len(set(gold)&set(ids[:5]))/len(set(gold)))
                        else:
                            metrics['nonempty']=int(bool(ids))
                        rows.append(dict(group=r['group'],ids=ids,protocol=protocol,**metrics))
                    protocolRows.extend(rows)
                assert len(rows)==500
                summarize(rows,['hit1','hit5','hit8','all5','recall5','mrr','nonempty'],engine=engine,dataset='LongMemEval',split=split+'-'+protocol)
        save(out/f'protocol-{engine}.jsonl',protocolRows)

def others():
    for engine in ['new-basic','v15-basic','Q0','R']:
        base=out/'main' if engine=='new-basic' else out/'rumba-retry'
        rows=read(base/f'rumba-{engine}.jsonl')
        assert len(rows)==3091
        for split in ['ru-ru','en-en','ru-en']:
            selected=[r for r in rows if r['split']==split]
            for label,part in [('all',selected),('abstention',[r for r in selected if r['abstention']]),
                               ('update',[r for r in selected if r['kind']=='UpdatingInfo'])]:
                if not part:continue
                summarize(part,['hit1','hit5','hit8','all5','recall5','mrr','missingAtDate'],engine=engine,dataset='RUMBA',split=split+'-'+label)
        base=out/'main' if engine=='new-basic' else out
        path=base/f'facts-{engine}.jsonl'
        if path.exists():
            rows=read(path)
            assert len(rows)==800
            for split in sorted(set(r['split'] for r in rows)):
                part=[r for r in rows if r['split']==split]
                summarize(part,['contains1','contains5','contains10'],engine=engine,dataset='FactConsolidation',split=split)

def funes():
    if hashlib.sha256((data/'score.py').read_bytes()).hexdigest()!='9077ffcbf2fab40915810cfade96a71cc334438923b411e2c69b53c954740092':
        raise ValueError('recall-eval score.py changed')
    sessions=pq.read_table(data/'funes-memory/traces.parquet',columns=['messages','session_id']).to_pylist()
    texts={(s['session_id'],i):json.loads(m)['content'] for s in sessions for i,m in enumerate(s['messages'])}
    original=data/'funes-memory/questions.jsonl'
    questions=read(original)
    assert len(questions)==240 and len(sessions)==139
    for file in sorted((out/'main').glob('hits-*.jsonl')):
        command=[sys.executable,data/'score.py',original,file]
        reply=subprocess.check_output(command,text=True)
        file.with_suffix('.txt').write_text(reply)
        name=file.stem[5:]
        engine,budget=name.rsplit('-',1)
        hits=read(file)
        rows=[]
        for row,question in zip(hits,questions,strict=True):
            assert row['id']==question['id']
            shown=[hit[0] for hit in row['hits'][:8]]
            pos=next((i+1 for i,x in enumerate(shown) if x in question['gold']),0)
            rows.append(dict(hit1=int(pos==1),hit5=int(0<pos<=5),hit8=int(pos>0),mrr=1/pos if pos else 0))
        summarize(rows,['hit1','hit5','hit8','mrr'],engine=engine,dataset='funes-memory',split=budget)
        summary[-1]['medianChars']=statistics.median(r['chars'] for r in hits)
        if budget!='None':continue
        # A separate, non-generative preview. Score only literal support that fits
        # in the displayed card. Never send the gold quote to a participant.
        preview=[]
        for row,q in zip(hits,questions,strict=True):
            shown=[]
            for hit in row['hits'][:8]:
                x=hit[0]
                text=texts[(x['session_id'],x['message'])]
                snippet=text[:260]
                card={**x,'snippet':snippet,'truncated':len(text)>len(snippet)}
                if len(json.dumps(shown+[card],ensure_ascii=False).encode())>1024:break
                shown.append(card)
            applicable=[x for x in shown if dict(session_id=x['session_id'],message=x['message']) in q['gold']]
            quote=q.get('quote','').strip()
            preview.append(dict(id=q['id'],linked=bool(applicable),visible=bool(quote) and any(quote in x['snippet'] for x in applicable),
                                presented=len(shown),chars=len(json.dumps(shown,ensure_ascii=False))))
        save(out/f'preview-{engine}.jsonl',preview)
        summarize(preview,['linked','visible'],engine=engine,dataset='funes-memory',split='preview1024')

long()
others()
funes()
with (out/'summary.csv').open('w') as f:
    writer=csv.DictWriter(f,fieldnames=list(dict.fromkeys(k for row in summary for k in row)))
    writer.writeheader()
    writer.writerows(summary)
(out/'summary.json').write_text(json.dumps(summary,indent=2)+'\n')
