"""Audit downloaded history keys, packet integrity and strict pre-target filters."""
import collections
import sys
import hashlib
import json
from pathlib import Path
import re
import pyarrow.parquet as pq

sha=lambda b:hashlib.sha256(b).hexdigest()
lab=Path.cwd()
out=lab.parent.parent/'vibe'
ids=pq.read_table(lab/'datasets/test.parquet',columns=['instance_id']).column(0).to_pylist()
targets={sha(s.encode())[:16]:s for s in ids}
assert len(targets)==111
manifest=json.loads((lab/'vibe-selected.json').read_text())
assert len(manifest)==(82 if '--extended' in sys.argv else 29)
downloads={x['key']:x for x in map(json.loads,(out/'history-download.jsonl').read_text().splitlines())}
safe=collections.Counter()
totals=collections.defaultdict(collections.Counter)
seen=set()
for key,paths in manifest.items():
    expected,n=targets[key].rsplit('-',1)
    for path in paths:
        name=path.split('/')[3]
        project,j=name.rsplit('-',1)
        assert project.lower()==expected.lower() and int(j)<int(n) and name not in ids
        digest=sha(path.encode())
        entry=downloads[digest]
        assert entry['status']==0 and sha((lab/'vibe-inputs'/digest).read_bytes())==entry['sha256']
        seen.add(digest)
    report=json.loads((out/f'history-{key}.json').read_text())
    packet=json.loads((lab/'vibe-packets'/f'{key}.json').read_text())
    assert key==packet['key']==report['key']
    safe[report['distinctSafe']]+=1
    assert len(report['engines'])==7
    for engine,stats in report['engines'].items():
        text=packet[engine]
        if stats['status']=='no-safe-history':
            assert not text and not report['distinctSafe']
            totals[engine].update(noSafeHistory=1)
            continue
        assert stats['status']==0
        assert stats['sha256']==sha(text.encode()) and len(text.encode())==stats['bytes']<=1024
        assert re.fullmatch(r'(?:# [A-Za-z0-9._ -]+\nEarlier inspection, [0-9]+ read actions\. Search terms: [A-Za-z0-9_ ]+\.\n)*',text)
        if engine in ('new-basic','v15-basic'):
            assert not stats['encoded']
        totals[engine].update(queries=1,nonempty=int(bool(text)),bytes=stats['bytes'],hits=stats['hits'])
assert seen==set(downloads)
print(json.dumps(dict(revision='11164976b4f920cdb0d0cd570ca572e49acea1e8',tasks=len(manifest),destinations=len(ids),
                      uniqueTrajectories=len(seen),pairs=sum(map(len,manifest.values())),selfOrFuture=0,
                      distinctSafeDocuments=sum(k*v for k,v in safe.items()),tasksByDocumentCount=safe,
                      engines=totals,protocol='filename and identifier allowlist, issue terms only, max 1024 bytes'),indent=2))
