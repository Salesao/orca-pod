"""Audit offline coverage, paired inputs and source identities from the evidence directory."""
from pathlib import Path
import collections
import hashlib
import json
import sys

lab=Path.cwd().resolve()
out=lab.parent.parent/'bench'
archive=lab.parent/'OrcaPod-Memory-Research-v1.5.0'
read=lambda f:json.loads(f.read_text())
rows=lambda f:[json.loads(s) for s in f.read_text().splitlines()]
sha=lambda f:hashlib.sha256(f.read_bytes()).hexdigest()
manifest=read(out/'stories-manifest.json')
for name,value in manifest['hashes'].items():
    assert sha(lab/'stories'/name)==value
config=read(out/'frozen.json')
for file,value in config['packageHashes'].items():
    assert sha(out/file)==value
datasets=rows(out/'datasets-pinned.jsonl')
for item in datasets:
    f=lab/'datasets'/item['name']
    with f.open('rb') as data:
        assert hashlib.file_digest(data,'sha256').hexdigest()==item['sha256']
base=['v15-basic','new-basic','v15-local','new-local','R','Q0','Q1']
audit=dict(inputs=len(datasets),paired={},archive=[],sources={},context={},deletion={},public={},changed={})
for split,engines,repeats,n in [('test',base+['new-always','new-off'],1,120),('closed',base,1,300),
        ('mixed',base,5,100),('cli',['R','Q0','Q1','new-basic','new-local'],1,120)]:
    signature=None
    for engine in engines:
        for index in range(10,10+repeats):
            folder=out/'runs'/f'{engine}-{split}-{index}'
            p=read(folder/'process.json')
            assert p['status']==0 and p['engine']==engine and p['split']==split
            if signature is None:
                signature=p['payloadSha']
            assert p['payloadSha']==signature
            records=rows(folder/'rows.jsonl')
            count=collections.Counter(r['op'] for r in records)
            assert count['query']==n and count['build']==1 and count['disk']==1
            if split=='mixed':
                assert count['sync']==1 and count['add']==10 and count['edit']==5 and count['delete']==2
            if engine=='new-basic':
                assert all(not x.get('diagnostics',{}).get('encoded') for x in records)
            if engine.startswith('new-') and engine!='new-basic':
                assert records[0]['status']['vectors']>=records[0]['indexed']
            if engine in ('Q0','Q1','R'):
                calls=rows(folder/'python.jsonl')
                searches=[x for x in calls if x['op']=='search']
                assert len(searches)==n
                if engine=='Q1':
                    assert all(x['embedded'] and x['counts']['vector'] for x in searches)
                elif engine=='Q0':
                    assert all(not x['counts']['vector'] for x in searches)
    audit['paired'][split]=dict(engines=len(engines),rounds=repeats,questions=n,sha256=signature)
for mode in ('basic','local'):
    current=rows(out/'runs'/f'v15-{mode}-test-10/rows.jsonl')
    ranked=[x['ids'] for x in current if x['op']=='query']
    for path in [archive/'results/search',archive/('baseline-e5' if mode=='local' else 'baseline-basic')]:
        file=path/f'test-{mode}.json'
        if not file.exists():
            continue
        baseline=read(file)
        ids=[x['ids'] for x in baseline['rows']]
        changed=[i for i,(l,r) in enumerate(zip(ranked,ids,strict=True)) if l!=r]
        audit['archive'].append(dict(name=str(file.relative_to(archive)),sha=sha(file),n=len(ranked),
                                     differences=changed))
    packets=rows(out/f'context-{mode}.jsonl')
    assert len(packets)==360
    assert all(r['bytes']<=r['tokens'] and r['charged']<=r['tokens'] for r in packets)
    audit['context'][mode]={}
    for size in (512,1024,2048):
        part=[p for p in packets if p['tokens']==size]
        assert len(part)==120
        audit['context'][mode][size]=dict(count=len(part),complete=sum(bool(p['all']) for p in part),
            usable=sum(bool(p['sufficient']) for p in part),maxBytes=max(p['bytes'] for p in part))
    checks=[r for r in rows(out/f'deletion-{mode}.jsonl') if 'filesWithMarker' in r]
    assert len(checks)==3
    assert all((r['filesWithMarker']>0)==(r['variant']=='retained') and r['filesWithNeighbor']>0 for r in checks)
    audit['deletion'][mode]=checks
model=lab.parent/'home/.orca-pod/models-v1/models/G_E5'
weights=sha(model/'onnx/model_quantized.onnx')
adapter=rows(out/'runs/Q1-test-10/python.jsonl')[0]
assert adapter['dimensions']==384 and adapter['device']=='cpu' and adapter['sha256']==weights
audit['sources']=dict(model=weights,tokenizer=sha(model/'tokenizer.json'),query=adapter['query'],passage=adapter['passage'])
mil=read(out/'public/integrity-3.json')
assert mil['passed'] and len(mil['outcomes'])==18
audit['integrity']=len(mil['outcomes'])
annotations=read(out/'public/annotations.json')
assert [annotations[k] for k in ('groups','abs','protocolChanged','protocolEmpty')]==[500,30,77,58]
audit['annotations']=annotations
summary=read(out/'public/summary.json')
for data in ('LongMemEval','RUMBA','FactConsolidation','funes-memory'):
    audit['public'][data]=sorted({r['engine'] for r in summary if r['dataset']==data})
for split in ('test','closed'):
    for mode in ('basic','local'):
        gold=read(lab/'stories/oracle/closed.json' if split=='closed' else archive/'OrcaPod-Search/test.json')
        def hits(engine):
            return [x['ids'] for x in rows(out/'runs'/f'{engine}-{mode}-{split}-10/rows.jsonl') if x['op']=='query']
        changes=[]
        for item,before,after in zip(gold,hits('v15'),hits('new'),strict=True):
            def positions(ids):
                return [ids.index(k)+1 if k in ids else None for k in item['gold']]
            if positions(before)!=positions(after):
                changes.append(dict(id=item['id'],kind=item['kind'],group=item['group'],
                                    before=positions(before),after=positions(after)))
        audit['changed'][split+'-'+mode]=changes
print(json.dumps(audit,indent=2))
