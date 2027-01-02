"""One fixed synthetic project, 100 live IPC reads, 10 writes and Light runs per path."""
import json
import tempfile
from mobile import here, isolated, lab, node, out, read, run, save

project = read(out/'frozen.json')['order'][0]
case = read(out/'inputs'/(project+'.json'))
for mode in ('basic', 'local'):
    for path in ('new','migration'):
        file = out/f'lifecycle-{mode}-{path}.json'
        if file.exists():
            continue
        with tempfile.TemporaryDirectory(dir=out/'scratch') as home:
            env = dict(isolated(home), ORCA_MODEL_HOME=str(lab/'home/.orca-pod/models-v1'))
            raw, resources = run([node, here/'mobile-lifecycle.mjs', path, mode, lab/'source'], home, env,
                                 json.dumps(dict(docs=case['docs'], task=case['task'])).encode())
        save(file, dict(**json.loads(raw), project=project, resources=resources))
        print(mode, path, resources, flush=True)
