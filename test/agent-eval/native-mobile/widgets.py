"""Run Flutter widgets and React Native components for each paired attempt."""
from collections import Counter
import json
from pathlib import Path
import re
import resource
import subprocess
import sys
import time

from driver import (here,isolated,out,read,save,sha,node)
from expressions import expression,parse,selftest


def patch(case,edit):
    updated={}
    for filename,source in case['files'].items():
        if edit is None:
            updated[filename]=source
            continue
        is_guard=filename.startswith('policy')
        marker='GUARD' if is_guard else 'STATE'
        old=case['oldGuard' if is_guard else 'oldState']+'; // '+marker
        value=expression(edit[marker.lower()],case['inputs' if is_guard else 'events'])
        assert source.count(old)==1
        updated[filename]=source.replace(old,value+'; // '+marker)
    return updated


def truth(case,oracle):
    combos=oracle['combos']
    def old(value,fields,bits):
        # The shipped broken expressions are single names or their negation.
        bit=bits[fields.index(value.lstrip('!'))]=='1'
        return (not bit) if value.startswith('!') else bit
    rows={}
    for name,value,fields,truth in [('guard',case['oldGuard'],case['inputs'],oracle['allow']),
                                    ('state',case['oldState'],case['events'],oracle['positive'])]:
        rows[name]=[]
        for num in combos:
            actual=old(value,fields,num)
            expected=num in truth
            rows[name].append(([x=='1' for x in num],expected,actual!=expected))
    sample=next(bits for bits,allowed,changed in rows['guard'] if allowed and not changed)
    return rows,sample


def flutter(case,oracle,token):
    rows,sample=truth(case,oracle)
    props=', '.join(name+': flags['+str(i)+']' for i,name in enumerate(case['inputs']))
    ctor=f"{token}.{case['feature']}({props}, request: request)"
    fixture=f"""
  Widget view{token}(List<bool> flags, Future<List<bool>> Function() request) =>
    MaterialApp(home: Scaffold(body: {ctor}));
"""
    cases=[]
    for group in ('guard','state','preserved'):
        checks=[]
        for name in ('guard','state'):
            for bits,expected,diff in rows[name]:
                if group!= (name if diff else 'preserved'):
                    continue
                params=json.dumps(bits)
                if name=='guard':
                    checks.append(f"""
    await tester.pumpWidget(view{token}({params}, () async => <bool>[]));
    expect(button().onPressed != null, {json.dumps(expected)}, reason: 'gate {params}');
""")
                else:
                    label=case['yes' if expected else 'no']
                    checks.append(f"""
    await tester.pumpWidget(view{token}({json.dumps(sample)}, () async => {params}));
    await tester.tap(find.byType(TextButton));
    await tester.pumpAndSettle();
    expect(find.text('{label}'), findsOneWidget, reason: 'response {params}');
""")
        if group=='preserved':
            checks.append(f"""
    var calls = 0;
    final wait = Completer<List<bool>>();
    await tester.pumpWidget(view{token}({json.dumps(sample)}, () {{ calls++; return wait.future; }}));
    final action = button().onPressed!;
    action();
    action();
    await tester.pump();
    expect(calls, 1);
    expect(find.text('Pending'), findsOneWidget);
    expect(button().onPressed, isNull);
    wait.completeError(StateError('simulated outage'));
    await tester.pumpAndSettle();
    expect(find.text('Unavailable'), findsOneWidget);
    expect(button().onPressed, isNotNull);
    await tester.pumpWidget(view{token}({json.dumps(sample)}, () async => [true, false, false]));
    await tester.tap(find.byType(TextButton));
    await tester.pumpAndSettle();
    expect(find.text('Unavailable'), findsNothing);
    expect(find.text('{case["label"]}'), findsOneWidget);
""")
        assert checks
        cases.append("  testWidgets('"+token+"_"+group+"', (tester) async {\n"
                     "    TextButton button() => tester.widget<TextButton>(find.byType(TextButton));\n"+
                     ''.join(checks)+"  });\n")
    return fixture+''.join(cases)


def react(case,oracle,token):
    rows,sample=truth(case,oracle)
    props=', '.join(name+': flags['+str(i)+']' for i,name in enumerate(case['inputs']))
    feature=case['feature']
    fixture=f"""
const {token} = require('./{token}/panel').{feature};
const view{token} = (flags, request) => React.createElement({token}, {{{props}, request}});
"""
    cases=[]
    for group in ('guard','state','preserved'):
        checks=[]
        for name in ('guard','state'):
            for bits,expected,diff in rows[name]:
                if group!= (name if diff else 'preserved'):
                    continue
                params=json.dumps(bits)
                if name=='guard':
                    checks.append(f"""
  act(() => tree.update(view{token}({params}, async () => [])));
  expect(!button().props.disabled).toBe({json.dumps(expected)});
""")
                else:
                    label=case['yes' if expected else 'no']
                    checks.append(f"""
  act(() => tree.update(view{token}({json.dumps(sample)}, async () => {params})));
  await act(async () => {{ await button().props.onPress(); }});
  expect(status()).toBe('{label}');
""")
        if group=='preserved':
            checks.append(f"""
  let rejectRequest;
  const wait = new Promise((resolve, reject) => {{ rejectRequest = reject; }});
  const provider = jest.fn(() => wait);
  act(() => tree.update(view{token}({json.dumps(sample)}, provider)));
  let completed;
  act(() => {{ completed = button().props.onPress(); button().props.onPress(); }});
  expect(provider).toHaveBeenCalledTimes(1);
  expect(button().props.disabled).toBe(true);
  expect(status()).toBe('Pending');
  await act(async () => {{ rejectRequest(new Error('simulated outage')); await completed; }});
  expect(status()).toBe('Unavailable');
  expect(button().props.disabled).toBe(false);
  act(() => tree.update(view{token}({json.dumps(sample)}, async () => [true, false, false])));
  await act(async () => {{ await button().props.onPress(); }});
  expect(status()).not.toBe('Unavailable');
""")
        assert checks
        cases.append(f"""
test('{token}_{group}', async () => {{
  let tree;
  act(() => {{ tree = create(view{token}({json.dumps(sample)}, async () => [])); }});
  const button = () => tree.root.findByType(Pressable);
  const status = () => tree.root.findByProps({{testID:'state'}}).props.children;
  try {{
{''.join(checks)}
  }} finally {{
    act(() => tree.unmount());
  }}
}});
""")
    return fixture+''.join(cases)


def execute(name,platform,batch):
    widget=platform=='flutter'
    home=out/'lab/home'
    run=out/'lab'/('widgets' if widget else 'rn')
    testdir=run/'test'/name
    testdir.mkdir(parents=True,exist_ok=True)
    env=dict(isolated(home),PUB_CACHE=str(home/'pub'),FLUTTER_SUPPRESS_ANALYTICS='true',
             NODE_ENV='test',TERM='dumb',NO_COLOR='1')
    mapping={}
    imports=[]
    suite=[]
    modules={}
    for i,(tag,case,oracle,edit) in enumerate(batch):
        token='tr'+str(i)
        mapping[token]=tag
        files=patch(case,edit)
        hashes={key:sha(text.encode()) for key,text in files.items()}
        modules[tag]=dict(hashes=hashes,changed=sum(case['files'][key]!=text for key,text in files.items()))
        target=testdir/token
        target.mkdir(exist_ok=True)
        for key,text in files.items():
            (target/key).write_text(text)
        if widget:
            imports.append(f"import '{token}/panel.dart' as {token};")
            suite.append(flutter(case,oracle,token))
        else:
            suite.append(react(case,oracle,token))
    if widget:
        script=testdir/'trial_test.dart'
        text=("import 'dart:async';\nimport 'package:flutter/material.dart';\n"
              "import 'package:flutter_test/flutter_test.dart';\n"+'\n'.join(imports)+
              '\nvoid main() {\n'+''.join(suite)+'}\n')
        args=[out/'lab/flutter/bin/flutter','--no-version-check','test','--no-pub','--machine',script]
    else:
        script=testdir/'trial.test.js'
        text=("const React = require('react');\nconst {Pressable} = require('react-native');\n"
              "const {create, act} = require('react-test-renderer');\n"+''.join(suite))
        report=out/'logs'/(name+'-jest.json')
        args=[node,run/'node_modules/jest/bin/jest.js','--runInBand','--json','--outputFile',report,
              '--runTestsByPath',script]
    script.write_text(text)
    stdout=out/'logs'/(name+'-'+platform+'.jsonl')
    stderr=stdout.with_suffix('.err')
    start=time.monotonic()
    before=resource.getrusage(resource.RUSAGE_CHILDREN)
    with stdout.open('w') as stream,stderr.open('w') as errors:
        result=subprocess.run(args,cwd=run,env=env,stdout=stream,stderr=errors,timeout=420)
    after=resource.getrusage(resource.RUSAGE_CHILDREN)
    metrics=dict(framework=platform,returncode=result.returncode,elapsedMs=1000*(time.monotonic()-start),
                 cpuMs=1000*(after.ru_utime+after.ru_stime-before.ru_utime-before.ru_stime),suiteSha=sha(script.read_bytes()))
    tests={}
    if widget:
        ids={}
        for line in stdout.read_text().splitlines():
            if not line.startswith('{'):
                continue
            obj=json.loads(line)
            if obj.get('type')=='testStart':
                ids[obj['test']['id']]=obj['test']['name']
            if obj.get('type')=='testDone':
                label=ids[obj['testID']]
                if re.fullmatch('tr[0-9]+_(guard|state|preserved)',label):
                    assert obj['result'] in ('failure','success','error') and not obj['skipped']
                    tests[label]=obj['result']=='success'
    else:
        assert report.exists(),stderr
        suite=read(report)
        assert not suite['numRuntimeErrorTestSuites'],stderr
        for test in suite['testResults'][0]['assertionResults']:
            assert test['status'] in ['passed','failed']
            tests[test['title']]=test['status']=='passed'
    assert len(tests)==3*len(batch),(stdout,len(tests),len(batch))
    for token,tag in mapping.items():
        score={key:tests[token+'_'+key] for key in ('guard','state','preserved')}
        modules[tag].update(score,resolved=all(score.values()))
    metrics.update(testGroups=len(tests),passed=sum(tests.values()))
    return modules,metrics


def main():
    selftest()
    name=sys.argv[2]
    calibrated=name=='calibration'
    target=out/'checks'/(name+'.json')
    assert not target.exists()
    trials=[]
    planned=read(out/'frozen.json')
    for key in planned['order']:
        case=read(out/'inputs'/(key+'.json'))
        oracle=read(out/'oracle'/(key+'.json'))
        if calibrated:
            for choice in ['base','policy','view','both']:
                edit=dict(guard=oracle['guard'] if choice in ('policy','both') else case['oldGuard'],
                          state=oracle['state'] if choice in ('view','both') else case['oldState'])
                trials.append((key+'-'+choice,case,oracle,edit))
        else:
            repeat=int(name.split('-')[-1])
            for m,g in planned['arms']:
                tag=f'{repeat}-{key}-{m}-{int(g)}'
                attempt=read(out/'trials'/(tag+'.json'))
                parsed=parse(attempt['text'],case)
                assert parsed==attempt['parsed']
                trials.append((tag,case,oracle,parsed))
    scores={}
    resources=[]
    for platform in ('flutter','react-native'):
        selected=[t for t in trials if t[1]['framework']==platform]
        values,metrics=execute(name,platform,selected)
        print(metrics,flush=True)
        scores.update(values)
        resources.append(metrics)
    if calibrated:
        for tag,outcome in scores.items():
            choice=tag.split('-')[-1]
            assert outcome['preserved'] and outcome['guard']==(choice in ('policy','both')) and outcome['state']==(choice in ('view','both')),(tag,outcome)
    save(target,dict(passed=True,scores=scores,resources=resources))


if __name__=='__main__':
    main()
