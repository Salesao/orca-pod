"""Replay strict proposals with an explicit, deterministic fallback, without reading targets."""
import hashlib
import json
import shutil
import sys
from pathlib import Path

from exact import check, contract

base = Path(sys.argv[1])
split = sys.argv[2]
src = base / "strict" / split
out = base / "preview" / split
shutil.copytree(src / "packets", out / "packets")
for folder in ("answers", "mutations"):
    (out / folder).mkdir()
for path in sorted((src / "answers").glob("*.json")):
    row = json.loads(path.read_text())
    key = row["id"]
    task = base / "inputs" / split / key
    data = json.loads((task / "input.json").read_text())
    source = task / "src" / data["path"]
    lines = source.read_text().splitlines(keepends=True)
    i = data["line"] - 1
    original = lines[i]
    job = contract(original.strip(), data["request"])
    for arm in row["answers"]:
        name = f"{key}-{arm['arm']}{source.suffix}"
        candidate = (src / "mutations" / name).read_text()
        assert arm["hash"] == hashlib.sha256(candidate.encode()).hexdigest()
        arm["preview"] = False
        if not arm["changed"] and job:
            assert candidate == source.read_text() and not arm["patch"]
            patch = check(dict(job, preview=True))["preview"]
            assert check(job, [patch])["valid"] == [True]
            indent = original[: len(original) - len(original.lstrip())]
            end = "\n" if original.endswith("\n") else ""
            candidate = "".join(lines[:i] + [indent + patch + end] + lines[i + 1 :])
            arm.update(preview=True, patch=patch, changed=True, hash=hashlib.sha256(candidate.encode()).hexdigest())
            print(key[:6], arm["arm"], flush=True)
        (out / "mutations" / name).write_text(candidate)
    (out / "answers" / path.name).write_text(json.dumps(row) + "\n")
