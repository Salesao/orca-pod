"""One offline trial. No model-controlled paths, commands or credentials from the host."""
import ast
import asyncio
import hashlib
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path

here = Path(__file__).parent.resolve()
results = Path.cwd().resolve()
lab = results.parent / 'lab/bench'
name, series, key = sys.argv[1:]
assert name in ('R', 'Q') and series in ('common', 'native', 'transport', 'hint')
assert results.name == 'native-cycle' and Path.home() == results / 'home'
common = series in ('common', 'transport')
story = next(s for s in json.loads((here / 'history.json').read_text()) if s['id'] == key)
session = 'bench-' + key
started = time.monotonic()
calls = []
phase = 'init'
model = 'qwen-coder-local'
port = 48673
endpoint = f'http://127.0.0.1:{port}/v1'
credential = dict(api_key='local-benchmark', base_url=endpoint)
current = None


def emit(op, **extra):
    print(json.dumps(dict(engine=name, series=series, story=key, phase=phase, op=op,
                         elapsedMs=round((time.monotonic()-started)*1000), **extra), default=str), flush=True)


def guard(event, args):
    if event == 'socket.connect' and args[1] == ('127.0.0.1', port):
        return
    if event == 'socket.getaddrinfo' and args[0] == '127.0.0.1' and int(args[1]) == port:
        return
    # ReMe atomically commits a temporary file using two same-directory hardlinks.
    if event == 'os.link' and args[2] == args[3] and args[2] >= 0 and all(Path(x).name == x for x in args[:2]):
        return
    if event in ('socket.connect', 'socket.getaddrinfo', 'socket.sendto', 'socket.bind', 'os.system',
                 'os.spawn', 'os.exec', 'subprocess.Popen', 'os.symlink', 'os.link'):
        raise PermissionError('Blocked unapproved endpoint, link or process')
    if event == 'open' and isinstance(args[0], (str, bytes)):
        path = Path(os.fsdecode(args[0])).resolve()
        if path == Path(os.devnull) or path.is_relative_to(current):
            return
        if args[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND):
            raise PermissionError('Blocked write outside test workspace')
        if path.is_relative_to(results.parent) and not path.is_relative_to(lab):
            raise PermissionError('Blocked host results read')
        if path.is_relative_to(here.parents[2]) and path.name != 'cedar.sha':
            raise PermissionError('Blocked host project read')


def verify(payload, tool):
    from jsonschema import validate
    if not isinstance(tool, dict) or set(tool) != {'name', 'arguments'}:
        raise ValueError('Not a single function call')
    args = tool['arguments']
    schema = next(x['function']['parameters'] for x in payload['tools'] if x['function']['name'] == tool['name'])
    if not isinstance(args, dict) or set(args) - schema.get('properties', {}).keys():
        raise ValueError('Undeclared arguments')
    validate(args, schema)
    if tool['name'] == 'reme_shell' and not re.fullmatch(
            r"(?:sed -n '[1-4],[1-4]p'|cat) remefs://(?:resource/codex/bench-[abc]/messages.jsonl|"
            r"session/codex/bench-[abc]/[A-Z]+.md|skills/builtin/[a-z-]+/SKILL.md|global/[A-Z]+.md)", args.get('cmd', '')):
        raise PermissionError('Blocked command outside read-only synthetic workspace')
    for k in ('path', 'name', 'session_id'):
        if k in args:
            value = args[k].removeprefix('remefs://')
            if value.startswith('/') or '..' in Path(value).parts:
                raise PermissionError('Unsafe path')


def measure_calls():
    import httpx2 as httpx
    send = httpx.AsyncClient.send

    async def logged(self, request, *args, **kwargs):
        if str(request.url) != endpoint + '/chat/completions' or calls.count(phase) >= (3 if common else 30):
            emit('blocked-request')
            raise PermissionError('Endpoint not allowed or budget exhausted')
        payload = json.loads(request.content)
        assert not payload.get('stream') and payload['model'] == model
        if 'max_completion_tokens' in payload:
            payload['max_tokens'] = payload.pop('max_completion_tokens')
        if common:
            payload['max_tokens'] = min(256, payload.get('max_tokens') or 256)
        # MLX uses text strings. Concatenate text-only blocks without rewriting content.
        for message in payload['messages']:
            # Qwen chat_template runs tojson on arguments. Avoid double encoding the wire JSON string.
            for call in message.get('tool_calls', []):
                if isinstance(call['function']['arguments'], str):
                    call['function']['arguments'] = json.loads(call['function']['arguments'])
            content = message.get('content')
            if isinstance(content, list):
                assert all(part['type'] == 'text' for part in content)
                message['content'] = ''.join(part['text'] for part in content)
        headers = dict(request.headers)
        headers.pop('content-length', None)
        request = httpx.Request(request.method, request.url, headers=headers, json=payload, extensions=request.extensions)
        calls.append(phase)
        tools = [t['function']['name'] for t in payload.get('tools', [])]
        assert set(tools) <= {'reme_read_inbox', 'reme_shell', 'reme_apply_patch', 'reme_search', 'reme_update_frontmatter',
                              'reme_list_frontmatter', 'reme_list_tags', 'reme_traverse',
                              'daily_write', 'read', 'edit', 'write', 'frontmatter_read', 'frontmatter_update', 'node_search'}
        emit('request', maxTokens=payload.get('max_tokens'), tools=tools, sha=hashlib.sha256(request.content).hexdigest(),
             messages=payload['messages'], schemas=payload.get('tools', []))
        response = await send(self, request, *args, **kwargs)
        await response.aread()
        body = response.json()
        emit('response', status=response.status_code, usage=body.get('usage'), output=body.get('choices'))
        response.raise_for_status()
        choice = body['choices'][0]
        msg = choice['message']
        for original in msg.get('tool_calls', []):
            f = original['function']
            verify(payload, {'name': f['name'], 'arguments': json.loads(f['arguments'])})
        if series == 'transport' and not msg.get('tool_calls'):
            # No repair, inferred argument, substring extraction or prompt feedback.
            match = re.fullmatch(r'\s*```json\s*([\s\S]+?)\s*```\s*', msg.get('content') or '')
            if match:
                try:
                    tool = json.loads(match[1])
                    verify(payload, tool)
                except Exception as exc:
                    emit('rejected-fence', reason=type(exc).__name__)
                else:
                    emit('normalized-fence', tool=tool)
                    msg['content'] = None
                    msg['tool_calls'] = [dict(id='call_' + str(len(calls)), type='function',
                                              function=dict(name=tool['name'], arguments=json.dumps(tool['arguments'])))]
                    choice['finish_reason'] = 'tool_calls'
                    return httpx.Response(200, json=body, request=request)
        return response
    httpx.AsyncClient.send = logged


def snapshot(folder):
    files = []
    for path in folder.rglob('*.md'):
        if 'skills' not in path.relative_to(folder).parts:
            files.append(dict(path=str(path.relative_to(folder)), text=path.read_text()))
    emit('snapshot', files=files)


async def execute(run, job, **fields):
    try:
        r = await run(job, **fields)
        emit(job, success=r.success, answer=r.answer, metadata=r.metadata)
        return r
    except Exception as exc:
        emit('job-error', job=job, error=repr(exc))
        return None


async def cycle(root, agent, run, ingest, reconcile, dream, folder):
    global phase
    await agent.start()
    try:
        if name == 'R':
            await execute(run, 'watch_codex')
        for index, pair in enumerate(story['turns']):
            phase = 'insert' if index == 0 else 'update'
            await ingest(index, pair)
            snapshot(folder)
            if index:
                phase = 'consolidate'
                await execute(run, dream)
                snapshot(folder)
            phase = 'before' if index == 0 else 'after'
            await reconcile()
            for i, question in enumerate(story['questions'] if index else story['questions'][:1]):
                r = await execute(run, 'search', query=question, **({'limit': 5} if common else {}))
                results = r.metadata.get('results', []) if r and r.success else []
                if name == 'R':
                    text = '\n'.join(p['content'] for hit in results for p in hit['passages'])
                else:
                    text = '\n'.join(hit['text'] for hit in results)
                emit('retrieval', index=i, question=question, text=text, hits=len(results), success=bool(r and r.success))
    finally:
        await agent.close()


async def reme(root):
    from reme import ReMe
    settings = dict(stream=False)
    if common:
        settings.update(max_retries=1, context_size=16384, parameters={'max_tokens': 256})
    tools = ['read_inbox', 'shell', 'apply_patch', 'search']
    if not common:
        tools.extend(['list_frontmatter', 'list_tags', 'update_frontmatter', 'traverse'])
    components = dict(context_agent={role: dict(settings={'job_tools': tools, **({'skills': [], 'inbox': {'min_items': 1}} if common else {})})
                                for role in ['auto_memory', 'auto_dream', 'auto_project']},
                      as_llm={'default': dict(settings=settings)})
    if common:
        components['agent_wrapper'] = {'default': dict(settings=dict(react_config=dict(max_iters=3)))}
    # ReMe's ShellStep is its own virtual filesystem dispatcher. No host process.
    shell = dict(steps=[dict(backend='fs_shell_step', settings=dict(
        read_paths=['session_dir', 'project_dir', 'global_dir', 'resource_dir'],
        write_paths=[], commands=['sed', 'cat']))])
    agent = ReMe(config='default_as', scheduler=False, components=components, jobs=dict(shell=shell))
    assert agent.paths.workspace == root / '.reme' and not agent.scheduler
    sessions = root / 'synthetic/2026/12/31'
    sessions.mkdir(parents=True)

    async def ingest(index, pair):
        records = [dict(type='session_meta', payload=dict(id=session))] if not index else []
        records.extend([dict(type='event_msg', payload=dict(type='user_message', message=pair[0], turn_id=str(index))),
                        dict(type='event_msg', payload=dict(type='task_complete', last_agent_message=pair[1], turn_id=str(index)))])
        with (sessions / 'rollout-bench.jsonl').open('a') as out:
            for i, event in enumerate(records):
                out.write(json.dumps(dict(event, timestamp=f'2026-12-31T02:0{index}:0{i}Z')) + '\n')
        for job in ['watch_codex', 'manage_agent', 'run_auto_memory']:
            await execute(agent.call, job)

    async def reconcile():
        index = await agent.component('keyword_index')
        await index.reconcile()

    await cycle(root, agent, agent.call, ingest, reconcile, 'run_auto_dream', agent.paths.workspace)


async def qwen(root):
    for line in (here.parents[1] / 'bench-memory/cedar.sha').read_text().splitlines():
        sha, path = line.split()
        if hashlib.sha256((lab / path).read_bytes()).hexdigest() != sha:
            raise RuntimeError('QwenPaw source checksum mismatch')
    sys.path.insert(0, str(lab))
    from qconfig import config
    from reme import ReMe
    from qp.agents.memory.reme_history import QwenPawAutoMemoryStep
    cfg = config(root, False)
    tree = ast.parse((lab / 'qpconfig.py').read_text())
    defs = {f.name: f for f in tree.body if isinstance(f, ast.FunctionDef)}

    def body(key):
        return next(v.value for v in defs[key].body if isinstance(v, ast.Return))

    def field(d, key):
        return next(v for k, v in zip(d.keys, d.values) if k.value == key)

    for k in ('as_llm', 'agent_wrapper', 'file_catalog', 'file_chunker'):
        cfg['components'][k] = ast.literal_eval(field(body('_base_components'), k))
    llm = cfg['components']['as_llm']['default']
    llm.update(credential=credential, model=model, stream=False)
    if common:
        llm.update(parameters=dict(max_tokens=256), max_retries=1, context_size=16384)
        cfg['components']['agent_wrapper']['default']['react_config']['max_iters'] = 3
    jobs = field(body('_base_config'), 'jobs')
    for k in ['daily_write', 'daily_list', 'read', 'write', 'edit', 'frontmatter_update', 'node_search',
              'frontmatter_read', 'auto_dream']:
        cfg['jobs'][k] = ast.literal_eval(field(jobs, k))
    step = ast.literal_eval(next(v.value for v in tree.body if isinstance(v, ast.Assign)
                                 and getattr(v.targets[0], 'id', None) == 'AUTO_MEMORY_STEP'))
    cfg['jobs']['auto_memory'] = dict(backend='base', steps=[dict(backend=step)])
    agent = ReMe(**cfg)
    agent.context.registry.register(QwenPawAutoMemoryStep, step)

    async def ingest(index, pair):
        messages = [dict(name=role, role=role, content=text) for role, text in zip(['user', 'assistant'], pair)]
        extra = {}
        if series == 'hint':
            extra['memory_hint'] = ('Use the available tools for any note operation. Return the call as '
                                    '<tool_call>{"name":"FUNCTION_NAME","arguments":{}}</tool_call> '
                                    'with all required arguments and no extra keys. No Markdown fences.')
        await execute(agent.run_job, 'auto_memory', messages=messages, session_id=session, include_images=False, **extra)

    async def reconcile():
        await execute(agent.run_job, 'scan')

    await cycle(root, agent, agent.run_job, ingest, reconcile, 'auto_dream', root)


with tempfile.TemporaryDirectory(dir=results / 'tmp') as tmp:
    current = Path(tmp).resolve()
    os.chdir(current)
    os.environ.clear()
    os.environ.update(HOME=str(current), TMPDIR=str(current), XDG_CACHE_HOME=str(current), LANG='en_US.UTF-8',
                      QWENPAW_RUNTIME_ID='pilot', LLM_MODEL_NAME=model, LLM_BASE_URL=endpoint,
                      LLM_API_KEY='local-benchmark', REME_CODEX_SESSIONS=str(current / 'synthetic'))
    sys.addaudithook(guard)
    measure_calls()
    emit('start', turns=len(story['turns']))
    try:
        asyncio.run(asyncio.wait_for((reme if name == 'R' else qwen)(current), timeout=480))
    finally:
        emit('end', calls=len(calls))
        os.chdir(results)
