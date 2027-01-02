"""One local MLX process per arm. No tools, provider history or prompt cache."""
import hashlib
import json
import sys
import time

start = time.perf_counter()
from mlx_lm import load, batch_generate
from mlx_lm.sample_utils import make_sampler
import mlx.core as mx

model, tokenizer = load(sys.argv[1])
print(json.dumps(dict(ready=True, loadMs=1000*(time.perf_counter()-start))), flush=True)
for line in sys.stdin:
    tic = time.perf_counter()
    prompts = json.loads(line)
    x = [tokenizer.apply_chat_template([dict(role='user', content=p)], tokenize=True,
                                       add_generation_prompt=True) for p in prompts]
    if not isinstance(x[0], list):
        x = [list(p['input_ids']) for p in x]
    assert all(0 < len(p) <= 4096 for p in x)
    res = batch_generate(model, tokenizer, x, max_tokens=3, sampler=make_sampler(temp=0),
                         return_token_ids=True, verbose=False)
    answers = [dict(choice=t.strip() if t.strip() in ('A','B','C') else '?',
                    promptHash=hashlib.sha256(prompt.encode()).hexdigest(),
                    answerHash=hashlib.sha256(t.encode()).hexdigest(),
                    inputTokens=len(p), outputTokens=len(tokens))
               for p, prompt, t, tokens in zip(x,prompts,res.texts,res.token_ids,strict=True)]
    print(json.dumps(dict(answers=answers, elapsedMs=(time.perf_counter()-tic)*1000,
                          mlxPeakBytes=mx.get_peak_memory(), modelCpuMs=time.process_time()*1000)), flush=True)
