"""One-time download. Run with CWD outside the checkout. No auth or private datasets."""
import concurrent.futures
import hashlib
import pathlib
import subprocess
import sys
import json

root = pathlib.Path.cwd()
sources = {
    'huggingface/recall-eval': ('e47b98d531af993bfc3fc290000dd8c80851b44f', [
        'score.py', 'funes-memory/questions.jsonl', 'funes-memory/sessions.jsonl', 'funes-memory/traces.parquet']),
    'ai-forever/RUMBA': ('d0480d86d4ef20701d8538dd3d50528ee065ab63', ['rumba-en.jsonl', 'rumba-ru.jsonl']),
    'ai-hyz/MemoryAgentBench': ('7ea066982b140a19337e17e60d45d4076e042faf',
                                ['data/Conflict_Resolution-00000-of-00001.parquet']),
    'xiaowu0162/longmemeval-cleaned': ('98d7416c24c778c2fee6e6f3006e7a073259d48f', ['longmemeval_s_cleaned.json']),
    'agentscope-ai/ReMe_longmemeval_clean_s_v2': ('f8bd08fd19ef175c99c7065c322191e16c69f0ea',
                                              ['longmemeval_s_reme_cleaned.json']),
    'Tongyi-ConvAI/VibeMemBench': ('11164976b4f920cdb0d0cd570ca572e49acea1e8', ['test.parquet'])
}

def fetch(url, dst):
    path = root / dst
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        temp = path.with_suffix(path.suffix+'.part')
        subprocess.run(['curl', '-fsSL', '--retry', '2', '--connect-timeout', '15',
                        '--max-time', '600', '--proto', '=https', url, '-o', temp], check=True)
        temp.rename(path)
    with path.open('rb') as f:
        digest = hashlib.file_digest(f, 'sha256').hexdigest()
    return dict(name=dst, source=url, bytes=path.stat().st_size, sha256=digest)

jobs=[(f'https://huggingface.co/datasets/{name}/resolve/{rev}/{file}', file)
      for name, (rev, files) in sources.items() for file in files]
jobs += [('https://huggingface.co/datasets/agentscope-ai/ReMe_longmemeval_clean_s_v2/resolve/'
          '657d34a9a637337b276460baec3400f3c0a7927d/longmemeval_s_reme_cleaned.json',
          'longmemeval_s_reme_protocol.json')]
jobs += [('https://codeload.github.com/topppg/memory-integrity-lab/tar.gz/refs/heads/main',
          'memory-integrity-lab.tgz')]
with concurrent.futures.ThreadPoolExecutor(4) as pool:
    results = [pool.submit(fetch,*args) for args in jobs]
    success=True
    for res, (url, name) in zip(results, jobs):
        try:
            print(json.dumps(res.result()), flush=True)
        except Exception as exc:
            success=False
            print(json.dumps(dict(name=name,error=str(exc))), flush=True)
sys.exit(0 if success else 1)
