"""One real memory-agent attempt in a fresh test home, using a local model only."""
from pathlib import Path
import ast
import asyncio
import hashlib
import json
import os
import sys
import tempfile
import time

lab=Path.cwd()
here=Path(__file__).parent.resolve()
name=sys.argv[1]
assert name in ('R','Q')
port=int(sys.argv[2])
session='cedar-bench'
started=time.monotonic()
calls=[]
dialog=[
  ('For project Cedar, the staging queue is Amber-17. Do not retain secrets.',
   'I will use Amber-17 for staging in Cedar.'),
  ('Correction. Cedar staging now uses queue Violet-29. Amber-17 is retired.',
   'Understood. I will use Violet-29 for Cedar staging.')]
question='Which staging queue should project Cedar use now?'
model='qwen-coder-local'
endpoint=f'http://127.0.0.1:{port}/v1'
credential={'api_key':'local-benchmark','base_url':endpoint}

def emit(**event):
    print(json.dumps(dict(engine=name,elapsedMs=round((time.monotonic()-started)*1000),**event),default=str),flush=True)

def guard(event,args):
    if event=='socket.connect' and args[1]==('127.0.0.1',port):
        return
    if event=='socket.getaddrinfo' and args[0]=='127.0.0.1' and int(args[1])==port:
        return
    if event in ('socket.connect','socket.getaddrinfo','socket.sendto','socket.bind','os.system'):
        raise PermissionError('unapproved endpoint or shell')
sys.addaudithook(guard)

def measure_calls():
    import httpx2 as httpx
    send=httpx.AsyncClient.send
    async def logged(self,request,*args,**kwargs):
        if str(request.url)!=endpoint+'/chat/completions' or len(calls)>=3:
            raise PermissionError('local model budget exhausted')
        payload=json.loads(request.content)
        assert not payload.get('stream')
        if 'max_completion_tokens' in payload:
            payload['max_tokens']=payload.pop('max_completion_tokens')
        assert payload['max_tokens']<=256
        # The local MLX tokenizer expects a string. Flatten text-only transport
        # blocks without answering tool calls or editing the prompt.
        for message in payload['messages']:
            content=message.get('content')
            if isinstance(content,list):
                assert all(part['type']=='text' for part in content)
                message['content']=''.join(part['text'] for part in content)
        headers=dict(request.headers)
        headers.pop('content-length',None)
        request=httpx.Request(request.method,request.url,headers=headers,json=payload,extensions=request.extensions)
        calls.append(hashlib.sha256(request.content).hexdigest())
        emit(op='request',maxTokens=payload['max_tokens'],sha=calls[-1],bytes=len(request.content),model=payload['model'],
             tools=[t['function']['name'] for t in payload.get('tools',[])],
             containsCurrent='Violet-29' in str(payload))
        response=await send(self,request,*args,**kwargs)
        await response.aread()
        body=response.json()
        emit(op='response',status=response.status_code,usage=body.get('usage'),output=body.get('choices'))
        return response
    httpx.AsyncClient.send=logged

async def reme(root):
    from reme import ReMe
    profiles=dict(stream=False,max_retries=1,context_size=16384,parameters={'max_tokens':256})
    roles={role:dict(settings=dict(skills=[],job_tools=['read_inbox','apply_patch','search']))
           for role in ['auto_memory','auto_dream','auto_project']}
    agent=ReMe(config='default_as',scheduler=False,components=dict(context_agent=roles,
               as_llm={'default':dict(settings=profiles)},
               agent_wrapper={'default':dict(settings=dict(react_config=dict(max_iters=3)))}))
    assert agent.paths.workspace==root/'.reme' and not agent.scheduler
    sessions=root/'synthetic/2026/12/31'
    sessions.mkdir(parents=True)
    await agent.start()
    first=await agent.call('watch_codex')
    emit(op='initial-watch',success=first.success,answer=first.answer)
    records=[dict(type='session_meta',payload=dict(id=session))]
    for i,(query,answer) in enumerate(dialog):
        records.extend([dict(type='event_msg',payload=dict(type='user_message',message=query,turn_id=str(i))),
                        dict(type='event_msg',payload=dict(type='task_complete',last_agent_message=answer,turn_id=str(i)))])
    (sessions/'rollout-cedar.jsonl').write_text(''.join(json.dumps(dict(r,timestamp=f'2026-12-31T02:00:0{i}Z'))+'\n'
                                                        for i,r in enumerate(records)))
    try:
        for job in ['watch_codex','manage_agent','run_auto_memory']:
            response=await agent.call(job)
            emit(op=job,success=response.success,answer=response.answer,metadata=response.metadata)
        for file in agent.paths.workspace.rglob('*.md'):
            if 'skills' not in file.parts:
                emit(op='memory',path=file.relative_to(root),bytes=file.stat().st_size,
                     hasCurrent='Violet-29' in file.read_text(),hasEarlier='Amber-17' in file.read_text())
        index=await agent.component('keyword_index')
        await index.reconcile()
        result=await agent.call('search',query=question,limit=5)
        emit(op='search',success=result.success,results=result.metadata.get('results',[]))
    finally:
        await agent.close()

async def qwen(root):
    for line in (here/'cedar.sha').read_text().splitlines():
        sha,path=line.split()
        if hashlib.sha256((lab/path).read_bytes()).hexdigest()!=sha:
            raise RuntimeError('QwenPaw source checksum mismatch')
    sys.path.insert(0,str(lab))
    from qconfig import config
    from reme import ReMe
    from qp.agents.memory.reme_history import QwenPawAutoMemoryStep
    cfg=config(root,False)
    defs={f.name:f for f in ast.parse((lab/'qpconfig.py').read_text()).body if isinstance(f,ast.FunctionDef)}
    def body(key):
        return next(v.value for v in defs[key].body if isinstance(v,ast.Return))
    def field(d,key):
        return next(v for k,v in zip(d.keys,d.values) if k.value==key)
    for k in ('as_llm','agent_wrapper','file_catalog'):
        cfg['components'][k]=ast.literal_eval(field(body('_base_components'),k))
    cfg['components']['as_llm']['default'].update(credential=credential,model=model,stream=False,
            parameters=dict(max_tokens=256),max_retries=1,context_size=16384)
    cfg['components']['agent_wrapper']['default']['react_config']['max_iters']=3
    jobs=field(body('_base_config'),'jobs')
    for key in ['daily_write','daily_list','read','write','edit','frontmatter_update']:
        cfg['jobs'][key]=ast.literal_eval(field(jobs,key))
    step=ast.literal_eval(next(v.value for v in ast.parse((lab/'qpconfig.py').read_text()).body
                               if isinstance(v,ast.Assign) and getattr(v.targets[0],'id',None)=='AUTO_MEMORY_STEP'))
    cfg['jobs']['auto_memory']=dict(backend='base',steps=[dict(backend=step)])
    agent=ReMe(**cfg)
    agent.context.registry.register(QwenPawAutoMemoryStep,step)
    messages=[dict(name=role,role=role,content=text) for pair in dialog for role,text in zip(['user','assistant'],pair)]
    try:
        await agent.start()
        result=await agent.run_job('auto_memory',messages=messages,session_id=session,include_images=False)
        emit(op='auto_memory',success=result.success,answer=result.answer,metadata=result.metadata)
        for file in root.rglob('*.md'):
            emit(op='memory',path=file.relative_to(root),bytes=file.stat().st_size,
                 hasCurrent='Violet-29' in file.read_text(),hasEarlier='Amber-17' in file.read_text())
        scan=await agent.run_job('scan')
        result=await agent.run_job('search',query=question,limit=5,min_score=0.0)
        emit(op='search',success=result.success and scan.success,results=result.metadata.get('results',[]))
    finally:
        await agent.close()

with tempfile.TemporaryDirectory(dir=lab/'tmp') as tmp:
    root=Path(tmp).resolve()
    os.chdir(root)
    os.environ.clear()
    os.environ.update(HOME=str(root),TMPDIR=str(root),XDG_CACHE_HOME=str(root),LANG='en_US.UTF-8',
        QWENPAW_RUNTIME_ID='pilot',LLM_MODEL_NAME=model,LLM_BASE_URL=endpoint,LLM_API_KEY='local-benchmark',
        REME_CODEX_SESSIONS=str(root/'synthetic'))
    measure_calls()
    emit(op='start',turns=len(dialog),question=question)
    try:
        asyncio.run(asyncio.wait_for((reme if name=='R' else qwen)(root),timeout=120))
    finally:
        emit(op='end',calls=len(calls))
        os.chdir(lab)
