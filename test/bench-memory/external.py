"""Public search-only experiments. Pass no question IDs, answers or labels to the search worker."""
import collections
import hashlib
import itertools
import json
import pathlib
import re
import subprocess
import sys
import time
import ijson
import pyarrow.parquet as pq

here=pathlib.Path(__file__).parent.resolve()
lab=pathlib.Path.cwd()
data=lab/'datasets'
engine,suite,out=sys.argv[1:]
out=pathlib.Path(out)
out.mkdir(exist_ok=True,parents=True)
worker=subprocess.Popen(['node',here/'subsystem.mjs',engine,lab,lab.parent/'source'],stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE,text=True,encoding='utf-8')
log=(out/f'{suite}-{engine}.jsonl').open('x')
counts=collections.Counter()
def row(**x):
    print(json.dumps(dict(engine=engine,**x),separators=(',',':')),file=log,flush=True)

def query(docs,questions):
    payload=dict(docs=docs,questions=questions)
    print(json.dumps(payload,ensure_ascii=True),file=worker.stdin,flush=True)
    result=json.loads(worker.stdout.readline())
    assert len(result['results'])==len(questions)
    counts['corpora']+=1
    counts['documents']+=len(docs)
    counts['queries']+=len(questions)
    return result

def grade(hits,gold):
    if not gold:
        return dict(nonempty=int(bool(hits)))
    top=set(hits[:5])
    first=next((i+1 for i,h in enumerate(hits) if h in gold),0)
    return dict(hit1=int(first==1),hit5=int(0<first<=5),hit8=int(0<first<=8),mrr=1/first if first else 0,
                all5=int(set(gold)<=top),recall5=len(set(gold)&top)/len(set(gold)))

def long():
    # The two annotations share exactly the same histories. Run inference once per
    # input, score separately. Never concatenate 500+500 as independent examples.
    def key(d):
        assert re.fullmatch(r'\d{4}/\d\d/\d\d \(\w+\) \d\d:\d\d',d),d
        return d[:10]+d[-5:]
    with (data/'longmemeval_s_cleaned.json').open('rb') as original, (data/'longmemeval_s_reme_cleaned.json').open('rb') as revised:
        pairs=zip(ijson.items(original,'item'),ijson.items(revised,'item'),strict=True)
        for group,(a,b) in enumerate(pairs):
            for field in ['question_id','question','question_date','haystack_session_ids','haystack_dates','haystack_sessions']:
                assert a[field]==b[field]
            sessions=a['haystack_sessions']
            dates=a['haystack_dates']
            names=a['haystack_session_ids']
            assert len(sessions)==len(dates)==len(names)
            counts['duplicateIds']+=int(len(names)!=len(set(names)))
            assert all(names.count(s)==1 for ref in (a,b) for s in ref['answer_session_ids'])
            abstain=a['question_id'].endswith('_abs')
            counts['originalAbs']+=int(abstain)
            counts['correctedEmpty']+=int(not b['answer_session_ids'])
            counts['changed']+=int(a['answer']!=b['answer'] or a['answer_session_ids']!=b['answer_session_ids'])
            counts['changesComparedWithOriginalFields']=counts['changesComparedWithOriginalFields']+int(
                b['original_answer']!=b['answer'] or b['original_answer_session_ids']!=b['answer_session_ids'])
            prior=[i for i,d in enumerate(dates) if key(d)<=key(a['question_date'])]
            counts['future']+=len(names)-len(prior)
            counts['withFuture']+=len(prior)<len(names)
            def doc(i):
                return '# Session '+dates[i]+'\n\n'+'\n\n'.join(str(t['role'])+' - '+t['content'] for t in sessions[i])
            cached=None
            for protocol,indices in [('all',list(range(len(names)))),('asOf',prior)]:
                if cached is None or len(indices)!=len(names):
                    cached=query([doc(i) for i in indices],[a['question']])
                    reused=False
                else:
                    reused=True
                result=cached['results'][0]
                ids=[indices[i] for i in result['ids']]
                for split,item in [('original',a),('corrected',b)]:
                    gold=[] if split=='original' and abstain else [names.index(x) for x in item['answer_session_ids']]
                    row(dataset='LongMemEval',split=split,protocol=protocol,group=group,ids=ids,kind=item['question_type'],
                        required=len(gold),missingAtDate=len(set(gold)-set(indices)),eligible=len(indices),reused=reused or split=='corrected',
                        buildMs=cached['buildMs'],ms=result['ms'],**grade(ids,gold))
            if group%25==0: print('long',group,dict(counts),flush=True)

def rumba():
    verified_pairs={f'0|q{i}' for i in range(5)}
    with (data/'rumba-en.jsonl').open() as fe,(data/'rumba-ru.jsonl').open() as fr:
        grouped=itertools.groupby(zip(fe,fr,strict=True),key=lambda pair:json.loads(pair[0])['conversation_idx'])
        for group,lines in grouped:
            buckets={}
            for left,right in lines:
                a,b=json.loads(left),json.loads(right)
                for field in ['id','conversation_idx']:
                    assert a[field]==b[field],(a['id'],field)
                for doclang,item in [('en',a),('ru',b)]:
                    earlier=[s for s in item['conversation'] if s['session_datetime']<=item['question_date']]
                    counts['withFuture']+=int(len(earlier)<len(item['conversation']))
                    sig=hashlib.sha256(json.dumps(earlier).encode()).hexdigest()
                    bucket=buckets.setdefault((doclang,sig),[earlier,[]])[1]
                    bucket.append((doclang,item))
                    if doclang=='en' and a['id'] in verified_pairs:
                        assert a['evidence']==b['evidence'] and a['question_date']==b['question_date']
                        bucket.append(('ru',b))
            for (doclang,_),(sessions,questions) in buckets.items():
                docs=['# Session '+s['session_datetime']+'\n\n'+'\n\n'.join(t['role']+' - '+t['message'] for t in s['conversation']) for s in sessions]
                names=[s['session_idx'] for s in sessions]
                batch=query(docs,[x['question'] for _,x in questions])
                for i,((language,x),result) in enumerate(zip(questions,batch['results'],strict=True)):
                    ids=[names[j] for j in result['ids']]
                    kind=x['category'].split(',')[0]
                    gold=x['evidence']
                    row(dataset='RUMBA',split=language+'-'+doclang,group=group,question=x['id'],ids=ids,kind=kind,
                        missingAtDate=len(set(gold)-set(names)),eligible=len(names),abstention=kind=='Abstention',
                        buildMs=batch['buildMs'] if not i else None,ms=result['ms'],**grade(ids,gold))
            if group%10==0:print('rumba',group,dict(counts),flush=True)

def facts():
    rows=pq.read_table(next((data/'data').glob('Conflict_Resolution*.parquet'))).to_pylist()
    for x in rows:
        name=x['metadata']['source']
        docs=x['context'].splitlines()[1:]
        assert all(line.startswith(str(i)+'. ') for i,line in enumerate(docs))
        run=query(docs,x['questions'])
        for i,(r,answers) in enumerate(zip(run['results'],x['answers'],strict=True)):
            ids=r['ids']
            def covers(limit):
                context='\n'.join(docs[j] for j in ids[:limit]).casefold()
                return int(any(a.casefold() in context for a in answers))
            row(dataset='FactConsolidation',split=name,group=i,ids=ids,ms=r['ms'],documents=len(docs),
                buildMs=run['buildMs'] if not i else None,contains1=covers(1),contains5=covers(5),contains10=covers(10))
        print('facts',name,dict(counts),flush=True)

def funes():
    sessions=pq.read_table(data/'funes-memory/traces.parquet',columns=['messages','session_id']).to_pylist()
    allowed={json.loads(line)['session_id'] for line in (data/'funes-memory/sessions.jsonl').open()}
    assert allowed=={s['session_id'] for s in sessions}
    docs=[]; refs=[]
    for s in sessions:
        for i,text in enumerate(s['messages']):
            turn=json.loads(text)
            if not turn.get('content','').strip():
                counts['emptyContent']+=1
                continue
            docs.append(turn['role']+' - '+turn['content'])
            refs.append({'session_id':s['session_id'],'message':i})
    questions=[json.loads(line) for line in (data/'funes-memory/questions.jsonl').open()]
    run=query(docs,[x['question'] for x in questions])
    for budget in [None,1024]:
        with (out/('hits-'+engine+'-'+str(budget)+'.jsonl')).open('x') as f:
            for i,(x,r) in enumerate(zip(questions,run['results'],strict=True)):
                ids=r['ids'][:8]
                hits=[]
                shown=[]
                for j in ids:
                    card={**refs[j],'message_text':docs[j]}
                    packed=json.dumps(shown+[card],ensure_ascii=False)
                    if budget and len(packed.encode())>budget: break
                    shown.append(card)
                    hits.append([refs[j]])
                # Serialize and deliver complete messages to a blind output sink.
                # Only references and character counts remain in the score file.
                packet=json.dumps(shown,ensure_ascii=False)
                assert [z['message_text'] for z in json.loads(packet)]==[docs[j] for j in ids[:len(hits)]]
                print(json.dumps(dict(id=x['id'],hits=hits,chars=len(packet))),file=f)
                row(dataset='funes-memory',split='all' if not budget else 'bytes1024',group=i,kind=x['kind'],
                    ids=ids,shown=len(hits),chars=len(packet),buildMs=run['buildMs'] if not i else None,ms=r['ms'])

try:
    if suite=='long': long()
    elif suite=='funes': funes()
    elif suite=='facts': facts()
    elif suite=='rumba': rumba()
    else: raise ValueError('unknown suite')
finally:
    worker.stdin.close()
    log.close()
    print('summary',suite,engine,dict(counts),flush=True)
    assert worker.wait()==0
