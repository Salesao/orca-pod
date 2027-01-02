"""Freeze a supplemental sample before running its fresh comparisons."""

import json
import os
import sys
import time
from pathlib import Path
from random import Random

from history import git, project_names, save, select, sha
from prepare import prepare

os.umask(0o077)
study = Path(sys.argv[1]).resolve()
parent = Path(sys.argv[2]).resolve()
repos = project_names(parent)
heads = json.loads((study / "heads.json").read_text())
if set(repos) != set(heads):
    raise ValueError("Project selection changed since history.py")
base = study / "fresh"
(base / "sealed").mkdir(parents=True, exist_ok=True)
old = list(json.loads((study / "sealed/judge.json").read_text()).values())
save(base / "heads.json", heads)
answers = {}
index = []
for name in repos:
    root = parent / name
    assert git(root, "rev-parse", "HEAD").decode().strip() == heads[name]
    select(base, root, name, heads[name], exclude=old)
    cases = json.loads((base / "sealed" / (name + ".json")).read_text())
    for case in cases:
        key = sha("parent:" + case["base"] + case["path"])[:16]
        assert key not in answers
        meta = prepare(base / "inputs/main" / key, root, case)
        index.append(dict(id=key, repo=name, split="main", **meta))
        answers[key] = case
        time.sleep(0.10)
    repeated = sum(any(t["commit"] == item["commit"] for t in old) for item in cases)
    print(name, "same commits", repeated, flush=True)
save(base / "sealed/judge.json", answers)
Random(8129).shuffle(index)
save(base / "manifest.json", index)
print(len(index), "new tasks", flush=True)
