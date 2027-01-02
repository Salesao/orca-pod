"""Materialize only parent sources for the offline solver. The judge stays separate."""

import json
import os
import re
import sys
import time
from collections import Counter
from pathlib import Path
from random import Random

from history import body, inventory, project_names, save, sha


def declarations(source):
    for number, line in enumerate(source.splitlines(), 1):
        m = re.match(
            r"(?:export (?:default )?)?(?:(?:abstract|final|sealed|base|static|async) )?(?:(?:class|enum|type|interface|function|mixin|extension|const|let|var) |(?:[\w<>?]+) +)(\w+)",
            line.strip(),
        )
        if (
            m
            and len(m[1]) >= 3
            and m[1] not in ("get", "set", "const", "new", "true", "false", "null", "this", "async")
        ):
            yield number, m[1], line.strip()


def record(path, src):
    # The same factual file outline for both memory implementations. Never read a later revision.
    items = [(n, line) for n, _, line in declarations(src)]
    imports = [
        (n, l.strip()) for n, l in enumerate(src.splitlines(), 1) if l.startswith(("import ", "export "))
    ]
    if not items:
        items = [
            (n, l.strip())
            for n, l in enumerate(src.splitlines(), 1)
            if len(l.strip()) > 12 and l.strip()[0].isalpha()
        ]
    shown = dict(items[:6] + imports[:3])
    return path + "\n" + "\n".join(f"L{n} {shown[n]}" for n in sorted(shown))


def prepare(folder, root, t):
    tree = inventory(root, t["base"])
    file = t["path"]
    line = t["line"]
    src = body(root, t["blob"])
    assert tree[file] == t["blob"] and src.splitlines()[line - 1].strip() == t["old"]
    words = set(re.findall(r"\w{3,}", file.lower() + " " + t["old"].lower()))

    def score(p):
        return (
            -int(Path(p).name in src or "/" + Path(p).stem + "'" in src),
            -len(words & set(re.findall(r"\w{3,}", p.lower()))),
            -len(os.path.commonprefix([p, file])),
            sha(p),
        )

    files = {file: src}
    for path in sorted(tree, key=score)[:40]:
        if path in files:
            continue
        other = body(root, tree[path])
        if other and len(record(path, other)) > len(path) + 16:
            files[path] = other
        if len(files) >= 5:
            break
    assert len(files) >= 3
    for p, s in files.items():
        dest = folder / "src" / p
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists():
            assert dest.read_text() == s
        else:
            dest.write_text(s)
    outlines = [dict(path=p, text=record(p, files[p])) for p in sorted(files)]
    names = [d for d in declarations(src) if d[0] <= line]
    symbol = next((name for _, name, s in reversed(names) if "class " in s or "function " in s), None)
    symbol = symbol or (names[-1][1] if names else Path(file).stem)
    query = " ".join(
        dict.fromkeys([Path(file).stem, symbol, *re.findall(r"[a-zA-Z_]\w{3,}", t["old"])[:4]])
    )
    work = "precise" if t["kind"] in ("value", "literal") else "related"
    save(
        folder / "input.json",
        dict(
            path=file,
            line=line,
            symbol=symbol,
            query=query,
            work=work,
            request=t["instruction"],
            outlines=outlines,
        ),
    )
    return dict(
        count=len(files),
        work=work,
        checksum=sha(
            (folder / "input.json").read_bytes() + b"".join(files[k].encode() for k in sorted(files))
        ),
    )


if __name__ == "__main__":
    os.umask(0o077)
    base = Path(sys.argv[1]).resolve()
    parent = Path(sys.argv[2]).resolve()
    repos = project_names(parent)
    if set(repos) != set(json.loads((base / "heads.json").read_text())):
        raise ValueError("Project selection changed since history.py")
    index = []
    answers = {}
    for repo in repos:
        cases = json.loads((base / "sealed" / (repo + ".json")).read_text())
        assert len({c["commit"] for c in cases}) == len(cases) > 25
        Random("holdout-v1-" + repo).shuffle(cases)
        for i, c in enumerate(cases):
            key = sha("parent:" + c["base"] + c["path"])[:16]
            split = "main" if i < 25 else "pilot"
            meta = prepare(base / "inputs" / split / key, parent / repo, c)
            index.append(dict(id=key, repo=repo, split=split, **meta))
            answers[key] = c
            time.sleep(0.095)
        print(repo, len(cases), "completed", flush=True)
    save(base / "sealed" / "judge.json", answers)
    Random(1027).shuffle(index)
    save(base / "manifest.json", index)
    print(Counter((a["split"], a["work"]) for a in index))
