"""Join only completed solver and judge outputs. Never expose the oracle to generation."""
import pathlib, json, hashlib, collections, sys
root=pathlib.Path(sys.argv[1])
v=root/'vibe'
def rows(name):
    if (v/name).exists():
        for line in (v/name).read_text().splitlines():
            if line.endswith('}'): yield json.loads(line)
modes=['code','new-basic','new-local','v15-basic','v15-local','r','q0','q1']
base={r['key']:r for r in rows('base.jsonl') if r.get('revision')==r['base']}
summary={}
details=[]
for m in modes:
    scores={r['key']:r for r in rows('evaluated-'+m+'.jsonl')}
    predictions=list(rows('solutions'+('' if m=='code' else '-'+m)+'.jsonl'))
    assert len(predictions)==len(set(r['key'] for r in predictions))
    count=collections.Counter()
    for attempt in predictions:
        key=attempt['key']
        assert attempt['base']==base[key]['base']
        result=scores.get(key)
        count['attempts']+=1
        count['tokens']+=attempt.get('usage',{}).get('total_tokens',0)
        if attempt.get('bytes'):count['patches']+=1
        if not result:continue
        assert attempt['sha256']==result['sha']
        count['evaluated']+=1
        outcome=result['outcome']
        if outcome=='resolved':
            assert result['failToPass']>0 and result['f2p']==result['failToPass'] and result['p2p']==result['passToPass']
            assert attempt['bytes']>0
        if result.get('output'):
            raw=(root/'lab/vibe-judge/logs'/result['output']).read_bytes()
            assert hashlib.sha256(raw).hexdigest()==result['output']
            # No parseable tests after a syntactically invalid generated edit.
            if outcome=='no-test-results' and attempt.get('bytes') and b'SyntaxError' in raw:
                outcome='invalid-edit'
        if outcome=='failed' and not result.get('parsed'):raise ValueError('missing parse')
        if outcome=='resolved':count['resolved']+=1
        elif outcome in ('failed','invalid-edit','invalid-patch'):count['failed']+=1
        else:count['unconfirmed']+=1
        if not attempt.get('bytes'):count['noEdit']+=1
        if result.get('reuse'):count['reused']+=1
        details.append(dict(key=key,mode=m,language=base[key]['language'],outcome=outcome,
                            reason=attempt.get('reason'),testLogHash=result.get('output'),patchSha=result['sha'],
                            failToPass=result.get('failToPass'),passToPass=result.get('passToPass'),
                            f2p=result.get('f2p'),p2p=result.get('p2p'),reuse=result.get('reuse')))
    summary[m]={k:count[k] for k in ['attempts','tokens','patches','evaluated','noEdit','resolved','failed','unconfirmed','reused']}
    summary[m]['tokensPerSuccess']=count['tokens']/count['resolved'] if count['resolved'] else None
completion=all(s['attempts']==29 and s['evaluated']==29 and not s['unconfirmed'] for s in summary.values())
out=dict(readyBases=len(base),eligible=29,total=111,complete=completion,
         uniqueTestLogs=len({x['testLogHash'] for x in details if x['testLogHash']}),arms=summary)
(v/'summary.json').write_text(json.dumps(out,indent=2))
(v/'graded.jsonl').write_text(''.join(json.dumps(x)+'\n' for x in details))
print(json.dumps(out))
