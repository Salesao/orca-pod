"""Rebuild anonymized, long-form measurement files from completed local records.

Usage: python3 test/bench-memory/measurements.py /path/to/OrcaPod-Memory-Results
Only numeric fields and enumerated labels may cross the export boundary.
"""
from collections import Counter
import csv
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile

ROOT = Path(sys.argv[1]).resolve()
BENCH = ROOT / 'bench'
AGENTS = ROOT / 'agents'
MOBILE139 = ROOT / 'retrieval/mobile-139/OrcaPod-Memory-Results/agents/mobile'
LABELS = set("""
basic local Q0 Q1 R r q0 q1 code none empty new-basic new-local new-always new-off v15-basic
v15-local recency no-memory original corrected all asOf bytes1024 ru-ru ru-en en-en
pilot closed test dev cli mixed project new migration never erased retained write answer
LongMemEval FactConsolidation funes-memory RUMBA
StaticUser Abstention UpdatingInfo TemporalCommonsense OpenDomainType Arithmetic ComplexRelations
DateExtraction UserQA Comparison CalendarUnderstanding OtherReasoning AsstQuery DeleteInfo
Ordering SocialRelationship TemporallyModifiedGeneralReasoning
current exact history multi none paraphrase ru unknown single-session-user multi-session
single-session-preference temporal-reasoning knowledge-update single-session-assistant
decision verdict investigation deletion isolation poisoning recall temporal
flutter react-native noisy useful unnecessary js ts kotlin swift javascript typescript
query build delete edit sync add disk update start search close read horizon legacy-setup maintenance
init natural light populate parallel integrity cold warm release model kt
1024 None preview1024 setup fetch context long rumba benchmark
proposed malformed-edit outside-safe-text-edit invalid-line-range resolved failed no-test-results
timeout invalid-patch environment test-patch-error judge-error
utf8-upper-estimate USS ri_phys_footprint darwin linux win32
""".split())
LABELS.update('factconsolidation_'+kind+'_'+size for kind in ('sh','mh') for size in ('6k','32k','64k','262k'))
GRADES = 'hit1 hit5 hit8 all5 recall5 mrr mrr9 mrr10 ndcg5 envelope512 envelope1024 envelope2048 stale5 both5 both8 nonempty'
PROCESS = ('durationMs cpuMs childCpuSampleMs processesObserved samplingCount unavailableSamples peakBytes '
           'memoryMiBSeconds sampledReadBytes sampledWriteBytes fsReadBlocks fsWriteBlocks swaps queries p50ms '
           'p95ms firstMs buildMs driverQueryCpuMs queryEncodes cache incomplete withheld unexpectedFallback '
           'derivedBytes peakUSSBytes ussMiBSeconds forcedBasic')
EVENT = ('ms clientCpuMs driverCpuMs encoded workerCpuMs pythonMs pythonIpcMs bytes incomplete queueMs computeMs '
         'cache vectorHits tokens responseBytes indexed indexBytes chunks vectors before sourceAndIndex storage')
DIAG = 'encoded queueMs computeMs startupMs maxE5Tokens rssMiB created reused chunks vectors scanned partial skipped cache'
RESOURCES = 'elapsedMs waitCpuMs sampledCpuMs processes peakBytes memoryMiBSeconds'
COUNTS = Counter()
COLUMNS = dict.fromkeys('id family phase status engine split attempt runId groupId pairId sourceId sourceRow recordSha256'.split())
SEEN = set()
OUT = None


def canonical(obj):
    return json.dumps(obj, ensure_ascii=True, separators=(',', ':'), sort_keys=True, allow_nan=False)


def sha(*parts):
    return hashlib.sha256(canonical(parts).encode()).hexdigest()


def label(value):
    return value if isinstance(value, str) and value in LABELS else None


def numeric(value):
    if isinstance(value, str):
        if not re.fullmatch(r'-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?', value):
            return None
        value = float(value) if re.search(r'[eE.]', value) else int(value)
    return value if isinstance(value, (int, float)) and math.isfinite(value) else None


def nums(row, fields):
    return {k: numeric(row[k]) for k in fields.split() if k in row}


def token_cost(usage):
    usage=usage or {}
    return {k: numeric(usage.get(v,(usage.get('prompt_tokens_details') or {}).get(v))) for k, v in (
        ('inputTokens','prompt_tokens'), ('outputTokens','completion_tokens'),
        ('totalTokens','total_tokens'), ('cachedTokens','cached_tokens'))}


def resource(row):
    return {**nums(row, RESOURCES), 'memoryMethod': label(row.get('memoryMethod'))}


def source(path):
    return sha('source',path.relative_to(ROOT).as_posix())


def emit(path, n, raw, family, phase, *, engine=None, split=None, attempt=None,
         status='observed', run=None, group=None, pair=None, slot=None, **data):
    sid = source(path)
    uid = sha('record', sid, n, phase, slot)
    if uid in SEEN:
        raise ValueError('Duplicate measurement ID '+uid)
    SEEN.add(uid)
    row = dict(id=uid, family=family, phase=phase, status=status, engine=label(engine),
               split=label(split), attempt=numeric(attempt), runId=sha('run', run or sid),
               groupId=sha('group', group) if group is not None else None,
               pairId=sha('pair', pair) if pair is not None else None,
               sourceId=sid, sourceRow=n, recordSha256=sha('observation', raw), **data)
    for k,v in row.items():
        if isinstance(v,str) and not re.fullmatch('[a-zA-Z0-9._-]{1,64}',v):
            raise ValueError('Unsafe export field '+k)
        if isinstance(v,(dict,list,tuple)):
            raise ValueError('Nested raw data in '+k)
    OUT.write(canonical(row)+'\n')
    COLUMNS.update(dict.fromkeys(row))
    COUNTS[family+'.'+phase]+=1


def records(path):
    if not path.is_file():
        return
    with path.open(encoding='utf-8', newline='') as stream:
        if path.suffix=='.csv':
            yield from enumerate(csv.DictReader(stream),1)
        elif path.suffix=='.jsonl':
            for n,line in enumerate(stream,1):
                if not line.strip():
                    continue
                try:
                    record=json.loads(line)
                except json.JSONDecodeError:
                    # An interrupted or still-appending writer may leave a short line.
                    emit(path,n,line,'input','parse',status='invalid' if line.endswith('\n') else 'pending')
                    continue
                yield n,record
        else:
            try:
                record=json.load(stream)
            except json.JSONDecodeError:
                emit(path,1,None,'input','parse',status='pending')
                return
            yield 1,record


def single(path):
    return next(records(path),(0,{}))[1]


def diagnostics(record):
    d=record.get('diagnostics') or {}
    return {**nums(d,DIAG), 'mode':label(d.get('mode')), 'selection':label(d.get('selection')),
            'reasonHash':sha(d['reason']) if d.get('reason') else None,
            'returned':len(record['ids']) if 'ids' in record else None,
            'withheld':numeric(record.get('withhold')),
            **{'worker'+k.title()+'Us':v for k,v in nums(d.get('workerCPU') or {},'user system').items()},
            **{'session'+k.title():v for k,v in nums(d.get('session') or {},
                'loads unloads queries documents hits failures cancellations').items()}}


def process(path,n,r,family,run,group=None):
    code=numeric(r.get('status'))
    emit(path,n,r,family,'process',engine=r.get('engine'),split=r.get('split'),attempt=r.get('attempt'),
         run=run, group=group, status='ok' if code==0 else 'failed' if code is not None else 'pending',
         exitCode=code,accounting=label(r.get('accounting')),platform=label(r.get('platform')),
         payloadHash=sha(r['payloadSha']) if r.get('payloadSha') else None,**nums(r,PROCESS))


def bench():
    runs=set()
    emitted=set()
    extra={}
    for path in sorted((BENCH/'runs').glob('*/rows.jsonl')):
        for n,r in records(path):
            extra[path.parent.name,r.get('sequence')]=(n,r)
    p=BENCH/'process.csv'
    for n,r in records(p):
        key='-'.join(r[k] for k in ('engine','split','attempt'))
        runs.add(key)
        process(p,n,r,'bench',key)
    p=BENCH/'events.jsonl'
    for n,r in records(p):
        key=r['run']
        emitted.add((key,r.get('order')))
        _,details=extra.get((key,r.get('order')),(0,{}))
        measures={**diagnostics(details), **nums(r,EVENT)}
        mode=measures.pop('mode')
        ordinal=r.get('key') if r['op']=='query' else None
        emit(p,n,r,'bench','event',engine=r['participant'],split=r['split'],attempt=r['attempt'],run=key,
             pair=['bench',r['split'],ordinal] if ordinal is not None else None,
             operation=label(r['op']),sequence=numeric(r.get('order')),mode=label(r.get('mode')) or mode,
             tokenUnit=label(r.get('tokenUnit')),**measures)
    # Include partial runs and newer attempts not yet in the statistics export.
    for folder in sorted((BENCH/'runs').glob('*')):
        if not folder.is_dir():
            continue
        key=folder.name
        parts=key.rsplit('-',2)
        if len(parts)!=3:
            continue
        engine,split,attempt=parts
        p=folder/'process.json'
        if key not in runs:
            r=single(p) or dict(engine=engine,split=split,attempt=attempt)
            process(p,1,r,'bench',key)
    for (key,order),(n,r) in extra.items():
        if (key,order) in emitted:
            continue
        engine,split,attempt=key.rsplit('-',2)
        p=BENCH/'runs'/key/'rows.jsonl'
        ordinal=r.get('key') if r.get('op')=='query' else None
        emit(p,n,r,'bench','event',engine=engine,split=split,attempt=attempt,run=key,
             pair=['bench',split,ordinal] if ordinal is not None else None,operation=label(r['op']),
             sequence=numeric(order),**{**nums(r,EVENT),**diagnostics(r)})
    p=BENCH/'graded.csv'
    seq=Counter()
    for n,r in records(p):
        key=(r['engine'],r['split'])
        emit(p,n,r,'bench','grade',engine=key[0],split=key[1],group=['bench',key[1],r['group']],
             pair=['bench',key[1],seq[key]],caseId=sha('case',r['id']),kind=label(r['kind']),**nums(r,GRADES+' ms'))
        seq[key]+=1
    for name in ('regression','recheck'):
        p=BENCH/(name+'.csv')
        for n,r in records(p):
            emit(p,n,r,'bench',name,engine=r.get('engine',r.get('name')),split=r['split'],attempt=r['attempt'],
                 kind=label(r.get('kind')),**nums(r,GRADES+' queries graded cpuMs peakBytes elapsedMs originalHit5 actualHit5 actualEncodes changedTop1 changedOrder'))
    p=BENCH/'status'
    if p.is_file():
        for n,line in enumerate(p.read_text().splitlines(),1):
            parts=line.rsplit(None,1)
            code=numeric(parts[-1]) if len(parts)==2 else None
            op=parts[0] if parts else ''
            engine=next((x for x in ('v15-basic','new-basic','v15-local','new-local','Q0','Q1','R') if x in op),None)
            emit(p,n,line,'bench','preparation',status='ok' if code==0 else 'failed' if code is not None else 'unknown',
                 operation=label(op.split('-')[0]),engine=engine,operationHash=sha(op),exitCode=code)


def public():
    main=BENCH/'public'
    files=set(main.rglob('*.jsonl')) | set(BENCH.glob('context-*.jsonl')) | set(BENCH.glob('context-attempt-*/*.jsonl'))
    for p in sorted(files):
        stage=p.parent.name
        match=re.fullmatch(r'(?:context-)?attempt-?(\d+)',stage)
        attempt=int(match[1]) if match else None
        name=p.stem
        role='preliminary' if attempt is not None else 'retry' if stage=='rumba-retry' else 'recorded'
        entries=list(records(p))
        if not entries:
            emit(p,1,None,'public','campaign',status='no-output',attempt=attempt)
        for n,r in entries:
            engine=r.get('engine') or name.split('-',1)[-1].removesuffix('-1024').removesuffix('-None')
            ds=r.get('dataset')
            phase='query'
            if name.startswith('protocol-'):
                ds='LongMemEval'
                phase='regrade'
            elif name.startswith(('hits-','preview-')):
                ds='funes-memory'
                phase='preview' if name.startswith('preview-') else 'presentation'
            elif name.startswith('context-'):
                phase='context'
            grp=r.get('group',r.get('id'))
            case=r.get('question',r.get('id',r.get('group')))
            width=r.get('tokens') if phase=='context' else 1024 if name.endswith('-1024') else None
            status='partial' if (ds=='FactConsolidation' and len(entries)<800 or
                ds=='LongMemEval' and phase=='query' and len(entries)<2000 or
                ds=='RUMBA' and len(entries)<3091) else 'observed'
            emit(p,n,r,'public',phase,engine=engine,split=r.get('split'),attempt=attempt,status=status,
                 group=['public',ds,grp],pair=['public',ds,case,r.get('protocol'),r.get('split'),width],
                 dataset=label(ds),protocol=label(r.get('protocol')),campaign=role,kind=label(r.get('kind')),
                 returned=len(r.get('ids',r.get('hits',[]))),budget=numeric(width),
                 **nums(r,GRADES+' ms buildMs required missingAtDate eligible reused documents contains1 contains5 contains10 '
                        'shown chars abstention linked visible presented bytes charged partial withheld all sufficient'))
    for p in sorted(main.rglob('*.log')):
        if p.with_suffix('.jsonl').is_file() and p.with_suffix('.jsonl').stat().st_size:
            continue
        raw=p.read_bytes()
        if re.search(rb'Traceback|Error:|ERR_|AssertionError|failed',raw):
            emit(p,1,hashlib.sha256(raw).hexdigest(),'public','campaign',status='failed')
    for p in sorted(main.glob('integrity-*.json')):
        data=single(p)
        attempt=int(p.stem.split('-')[-1])
        for n,r in enumerate(data.get('outcomes',[]),1):
            emit(p,n,r,'integrity','probe',engine='new-basic',attempt=attempt,
                 status='passed' if r.get('passed') else 'failed',category=label(r.get('category')),
                 group=['integrity',r['case']],pair=['integrity',r['case'],r['probe']],
                 **nums(r,'passed probe foreign_records unverifiable_records'))
        for n,value in enumerate(data.get('retrieval_ns',[]),1):
            emit(p,n,value,'integrity','latency',engine='new-basic',attempt=attempt,ms=value/1e6)
    p=main/'summary.csv'
    for n,r in records(p):
        if r.get('dataset')=='funes-memory':
            emit(p,n,r,'public','official-summary' if r['split']!='preview1024' else 'preview-summary',
                 engine=r['engine'],dataset='funes-memory',split=r['split'],
                 **nums(r,'rows medianChars linked linkedN visible visibleN hit1 hit1N hit5 hit5N hit8 hit8N mrr mrrN'))
    for p in sorted(BENCH.glob('deletion-*.jsonl')):
        for n,r in records(p):
            emit(p,n,r,'deletion','probe' if 'probe' in r else 'audit',engine=r.get('mode'),
                 mode=label(r.get('actual')),variant=label(r.get('variant')),
                 **nums(r,'probe markerPresent neighborPresent withhold filesWithMarker filesWithNeighbor'))


def projects():
    root=ROOT/'projects'
    repos=list(single(root/'plan.json').get('repositoryHeads',{}))
    for p in sorted(root.glob('*recheck*.json')):
        raw=single(p)
        if isinstance(raw,list):
            for n,r in enumerate(raw,1):
                emit(p,n,r,'project','recheck',engine=r.get('engine'),group=['project',r.get('repo')],
                     **nums(r,'queries changedTop1 originalHit5 actualHit5 changedHit5 changedTop5 changedOrder'))
    for folder in sorted((root/'runs').glob('*')):
        if not folder.is_dir():
            continue
        p=folder/'process.json'
        engine,attempt=folder.name.rsplit('-',1)
        r=single(p) or dict(engine=engine,attempt=numeric(attempt),split='project')
        engine=r.get('engine')
        number=r.get('attempt')
        group=['project',repos[number%10]] if isinstance(number,int) and number%10<len(repos) else None
        run=['project',engine,number]
        process(p,1,r,'project',run,group)
        p=folder/'rows.jsonl'
        for n,row in records(p):
            emit(p,n,row,'project','event',engine=engine,attempt=number,run=run,group=group,
                 pair=[group,row.get('key')] if row.get('op')=='query' else None,
                 operation=label(row.get('op')),sequence=numeric(row.get('sequence')),
                 **{**nums(row,EVENT),**diagnostics(row)})
        p=folder/'python.jsonl'
        for n,row in records(p):
            emit(p,n,row,'project','adapter',engine=engine,attempt=number,run=run,group=group,
                 operation=label(row.get('op')),**nums(row,'ipcMs embedded reused embedMs lexicalChunks pythonCpuMs pythonMs'),
                 **nums(row.get('counts') or {},'returned vector keyword hybrid'))
    for p in sorted(root.glob('*graded.csv')):
        match=re.fullmatch(r'repeat-(\d+)-graded',p.stem)
        repeat=int(match[1]) if match else 0
        seq=Counter()
        for n,r in records(p):
            key=r['repo'],r['engine']
            group=['project',r['repo']]
            trial=repos.index(r['repo'])+(repeat if r['engine'].startswith('new-') else 0)
            emit(p,n,r,'project','grade',engine=r['engine'],attempt=repeat,group=['project',r['repo']],
                 run=['project',r['engine'],trial],pair=[group,seq[key]],caseId=sha('commit',r['repo'],r['commit']),
                 reused=bool(repeat and not r['engine'].startswith('new-')),
                 **nums(r,GRADES+' targets reachable'))
            seq[key]+=1


def mobile(root,version):
    manifest=single(root/'frozen.json').get('versions',{}).get('graphify')
    proof=single(ROOT/'retrieval/mobile-139/verified.json').get('graphify') if root==MOBILE139 else manifest
    common=dict(graphifyVersion=version if proof=='graphify '+version else None,
                graphifyManifest='0.9.108' if manifest=='graphify 0.9.108' else None)
    for p in sorted((root/'trials').glob('*.json')):
        r=single(p)
        if not r:
            continue
        key=r['project']
        case=single(root/'inputs'/(key+'.json'))
        score=single(p.with_suffix('.score'))
        result=numeric(score.get('resolved'))
        state='pending' if result is None else 'resolved' if result else 'failed'
        run=['mobile',version,key,r['memory'],r['repeat'],r['graph']]
        group=['mobile',key]
        pair=['mobile',key,r['repeat']]
        args=dict(engine=r['memory'],attempt=r['repeat'],run=run,group=group,pair=pair,
                  split='pilot' if r['repeat']==0 else 'test',graph=numeric(r['graph']),
                  platform=label(case.get('platform')),condition=label(case.get('condition')),**common)
        emit(p,1,r,'mobile','solver',status=state,resolved=result,**args,**token_cost(r.get('usage')),
             **nums(r,'serverCpuDuringRequestMs serverRss elapsedMs'))
        if score:
            counts={}
            for key,field in (('ftp','failToPass'),('ptp','passToPass')):
                if key in score:
                    counts[field]=len(score[key])
                    counts[field+'Passed']=sum(map(bool,score[key]))
            emit(p.with_suffix('.score'),1,score,'mobile','judge',status=state,resolved=result,
                 **args,**counts,**resource(score.get('resources') or {}))
    for p in sorted((root/'graphs').glob('*.json')):
        r=single(p)
        s=r.get('summary') or {}
        emit(p,1,r,'mobile','graph',group=['mobile',p.stem],graph=True,
             nodes=len(s.get('nodes',[])),edges=len(s.get('edges',[])),**resource(r.get('resources') or {}),**common)
    for p in sorted((root/'retrieval').glob('*.json')):
        r=single(p)
        key,engine=p.stem.split('-',1)
        group=['mobile',key]
        emit(p,1,r,'mobile','retrieval',group=group,engine=engine,**resource(r.get('resources') or {}),**common)
        for n,row in enumerate(r.get('rows',[]),1):
            emit(p,n,row,'mobile','event',group=group,engine=engine,operation=label(row.get('op')),
                 **{**nums(row,EVENT),**diagnostics(row)},**common)
    for p in sorted(root.glob('lifecycle-*.json')):
        r=single(p)
        args=dict(group=['mobile',r.get('project')],engine=r.get('mode'),profile=label(r.get('profile')),**common)
        emit(p,1,r,'mobile','lifecycle',**args,**resource(r.get('resources') or {}))
        for n,row in enumerate(r.get('metrics',[]),1):
            emit(p,n,row,'mobile','step',**args,operation=label(row.get('name')),
                 **nums(row,'ms i encoded items hits cache bytes inspected operations verified'))


def agent_runs():
    p=AGENTS/'cedar.jsonl'
    for n,r in records(p):
        emit(p,n,r,'cedar','solver',engine=r.get('engine'),mode=label(r.get('mode')),
             **nums(r,'ms extracted correct stale retainedOldInContext'))
        for i,usage in enumerate(r.get('usage',[])):
            emit(p,n,usage,'cedar','usage',slot=i,engine=r.get('engine'),mode=label(r.get('mode')),
                 operation=label(usage.get('stage')),**token_cost(usage))
    p=AGENTS/'lifecycle.jsonl'
    for n,r in records(p):
        emit(p,n,r,'agent','lifecycle',sequence=n,group=['checkpoint',r.get('checkpoint')],
             references=len(r.get('evidence',[])),**token_cost(r.get('usage')))


def vibe():
    root=ROOT/'vibe'
    for p in sorted(root.glob('base*.jsonl')):
        for n,r in records(p):
            emit(p,n,r,'vibe','environment',group=['vibe',r.get('key')],language=label(r.get('language')),
                 campaign='recorded' if p.stem=='base' else 'preliminary',
                 status='ready' if r.get('ready') else 'unavailable',ms=1000*r['elapsed'] if 'elapsed' in r else None,
                 exitCode=numeric(r.get('code')),**nums(r,'tracked ready'))
    for p in sorted(root.glob('solutions*.jsonl')):
        for n,r in records(p):
            engine=r.get('mode') or ('code' if p.stem=='solutions' else p.stem.removeprefix('solutions-'))
            key=r.get('key')
            emit(p,n,r,'vibe','solver',engine=engine,group=['vibe',key],pair=['vibe',key],
                 run=['vibe',engine,key],status=label(r.get('reason')) or 'unclassified',
                 language=label(r.get('language')),**token_cost(r.get('usage')),
                 **nums(r,'sourceCount excerptCount sourceChars history historyBytes cachedSourcePrompt readMs modelMs bytes elapsedMs'))
    for p in sorted(root.glob('evaluated-*.jsonl')):
        for n,r in records(p):
            key,engine=r.get('key'),r.get('mode')
            outcome=label(r.get('outcome')) or 'unclassified'
            # A missing test report is not evidence that the patch failed.
            result=(outcome=='resolved') if outcome in ('resolved','failed','invalid-patch') else None
            if result and (not r.get('failToPass') or r['f2p']!=r['failToPass'] or r['p2p']!=r['passToPass']):
                raise ValueError('Inconsistent test verdict')
            emit(p,n,r,'vibe','judge',engine=engine,group=['vibe',key],pair=['vibe',key],
                 run=['vibe',engine,key],status=outcome,resolved=result,reused='reuse' in r,
                 reusedFrom=label(r.get('reuse')),ms=r['elapsed']*1000 if 'elapsed' in r else None,
                 exitCode=numeric(r.get('exit')),failToPassPassed=numeric(r.get('f2p')),
                 passToPassPassed=numeric(r.get('p2p')),**nums(r,'size failToPass passToPass changed exact parsed'))
    p=root/'format-dev.jsonl'
    for n,r in records(p):
        emit(p,n,r,'vibe','format',split='dev',**token_cost(r.get('usage')))


def scale():
    for name in ('basic','local','basic-before','first'):
        p=ROOT/'logs'/('scale-'+name+'.jsonl')
        for n,r in records(p):
            args=dict(engine=r.get('mode'),operation=label(r.get('operation')),sequence=n,
                      campaign='recorded' if name in ('basic','local') else 'preliminary',
                      group=['scale',r.get('count')],temperature=label(r.get('phase')))
            emit(p,n,r,'scale','event',**args,**nums(r,'ms count ownerKiB bytes event versions agents edited deleted'),
                 **diagnostics(r))
            for i,value in enumerate(r.get('times',[])):
                emit(p,n,value,'scale','sample',slot=i,**args,agents=numeric(r.get('agents')),sample=i,ms=numeric(value))


def build():
    global OUT
    if not all((BENCH/file).is_file() for file in ('events.jsonl','graded.csv','process.csv')):
        raise SystemExit('Missing baseline exports in the supplied results directory')
    with tempfile.TemporaryDirectory(dir=ROOT,prefix='.measure-') as scratch:
        temp=Path(scratch)
        data,summary=temp/'MEASUREMENTS.jsonl',temp/'measurements.csv'
        with data.open('w',encoding='utf-8') as stream:
            OUT=stream
            bench()
            public()
            projects()
            mobile(AGENTS/'mobile','0.9.108')
            mobile(MOBILE139,'0.9.139')
            agent_runs()
            vibe()
            scale()
        with data.open(encoding='utf-8') as stream,summary.open('w',encoding='utf-8',newline='') as dest:
            writer=csv.DictWriter(dest,fieldnames=list(COLUMNS))
            writer.writeheader()
            for line in stream:
                writer.writerow(json.loads(line))
        for file in (data,summary):
            file.chmod(0o600)
            os.replace(file,ROOT/file.name)
    hashes={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in (ROOT/'MEASUREMENTS.jsonl',ROOT/'measurements.csv')}
    print(canonical(dict(total=len(SEEN),columns=len(COLUMNS),counts=dict(COUNTS),sha256=hashes)))


if __name__=='__main__':
    build()
