"""Read local Git objects only. Never check out a customer tree or record commit messages."""

import hashlib
import json
import os
import re
import subprocess as sp
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

def project_names(root):
    config = os.environ.get("ORCA_EVAL_PROJECTS")
    if not config:
        raise ValueError("Set ORCA_EVAL_PROJECTS to a private project manifest")
    data = json.loads(Path(config).read_text())
    if not isinstance(data, dict) or len(data) != 4:
        raise ValueError("Expected four sibling repositories")
    for name in data:
        if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*", name) or (root / name).resolve() != root / name:
            raise ValueError("Invalid sibling directory")
    return list(data)


sha = lambda s: hashlib.sha256(s if isinstance(s, bytes) else s.encode()).hexdigest()
bad = re.compile(
    r"config|private|secret|passw|credit|auth|payment|signing|test|mock|env|token|keychain|firebase|generated|\.g\.|\.freezed\.|client_id|certifi|\.spec\.|/api/|/vendor/|/dist/|i18n|translations|localiz|\.min\.",
    re.IGNORECASE,
)
sensitive = re.compile(
    r"://|[\w.]+@[\w.]+|bearer |api[_-]?key|passw|secret|authorization|access.?token|private.?key|[a-zA-Z0-9+/]{35,}|\d{9,}|(?:\d+\.){3}\d+",
    re.IGNORECASE,
)


def safe(f):
    return bool(
        re.fullmatch(r"(?:lib|src)/[a-zA-Z0-9_./-]+\.(?:jsx?|tsx?|dart)", f)
        and ".." not in f
        and not bad.search(f)
    )


def git(root, *args):
    env = {k: os.environ[k] for k in ("HOME", "TMPDIR", "PATH")}
    env.update(
        GIT_OPTIONAL_LOCKS="0", GIT_NO_LAZY_FETCH="1", GIT_CONFIG_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0"
    )
    return sp.check_output(
        [
            "git",
            "-C",
            root,
            "--no-pager",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
            *args,
        ],
        env=env,
        stderr=sp.DEVNULL,
        timeout=75,
    )


def inventory(root, rev):
    entries = {}
    for s in git(root, "ls-tree", "-rz", "--long", rev).decode(errors="replace").split("\0"):
        if not s:
            continue
        info, p = s.split("\t", 1)
        mode, kind, h, n = info.split()
        if mode in ("100644", "100755") and kind == "blob" and safe(p) and 90 <= int(n) <= 48000:
            entries[p] = h
    return entries


def body(root, oid):
    data = git(root, "cat-file", "blob", oid)
    if b"\0" in data:
        return ""
    try:
        s = data.decode()
    except UnicodeError:
        return ""
    return "" if sensitive.search(s) or "\r" in s or any(len(l) > 500 for l in s.splitlines()) else s


def history(root, head, *, branches=False):
    parents = git(root, "rev-list", "--first-parent", "--max-count=401", head).decode().splitlines()
    parent = dict(zip(parents, parents[1:]))
    if branches:
        rows = git(root, "rev-list", "--parents", "--no-merges", "--max-count=500", head)
        parent = dict(parts for line in rows.decode().splitlines() if len(parts := line.split()) == 2)
    cmd = [
        "log",
        *(
            ["--full-history", "--no-merges"]
            if branches
            else ["--first-parent", "--diff-merges=first-parent"]
        ),
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--max-count=400",
        "--diff-filter=M",
        "--format=START%H",
        "--no-color",
        "-U0",
        head,
        "--",
        "src/*.ts",
        "src/*.tsx",
        "src/*.js",
        "src/*.jsx",
        "lib/*.dart",
    ]
    data = git(root, *cmd)
    for section in re.split(rb"(?m)^START([0-9a-f]{40})\n", data)[1:]:
        if re.fullmatch(rb"[0-9a-f]{40}", section):
            rev = section.decode()
            continue
        if rev not in parent:
            continue
        for part in section.split(b"diff --git ")[1:]:
            path = part.split(b"\n", 1)[0].split(b" b/")[-1].decode(errors="replace")
            if not safe(path):
                continue
            for m in re.finditer(
                rb"(?m)^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@[^\n]*\n((?:[-+][^\n]*\n)+)", part
            ):
                lines = m[4].splitlines()
                removed = [l[1:] for l in lines if l.startswith(b"-")]
                added = [l[1:] for l in lines if l.startswith(b"+")]
                if len(removed) != len(added) or len(removed) > 12:
                    continue
                for index, (left, right) in enumerate(zip(removed, added)):
                    try:
                        a, b = left.decode().rstrip(), right.decode().rstrip()
                    except UnicodeError:
                        continue
                    if (
                        max(len(a), len(b)) > 124
                        or min(len(a.strip()), len(b.strip())) < 7
                        or a.strip() == b.strip()
                    ):
                        continue
                    if a.lstrip().startswith(
                        ("import ", "export {", "//", "*", "/*", "@", "#")
                    ) or sensitive.search(a + b):
                        continue
                    if a[: len(a) - len(a.lstrip())] != b[: len(b) - len(b.lstrip())]:
                        continue
                    yield rev, parent[rev], path, int(m[1]) + index, a, b


atoms = re.compile(
    r"""'[^'\\\n]*'|"[^"\\\n]*"|[a-zA-Z_$][a-zA-Z_$0-9]*|\d+(?:\.\d+)?|===|!==|=>|==|!=|<=|>=|&&|\|\||\?\?|\S"""
)


def change(a, b):
    if any(x in a + b for x in ("//", "/*", "*/", "=> {", "TODO", "`")):
        return
    u, v = atoms.findall(a), atoms.findall(b)
    if len(u) < 3 or len(v) < 3:
        return
    while u and v and u[0] == v[0]:
        u.pop(0)
        v.pop(0)
    while u and v and u[-1] == v[-1]:
        u.pop()
        v.pop()
    if not u and not v:
        return
    if len(u) == len(v) == 1:
        x, y = u[0], v[0]
        if a.count(x) != 1 or a.replace(x, y) != b:
            return
        if y in ["true", "false", "null", "undefined"]:
            meaning = {
                "true": "enabled",
                "false": "disabled",
                "null": "explicitly absent (null)",
                "undefined": "undefined",
            }
            return "value", f"Set the option currently using {x} to be {meaning[y]}."
        if x[0].isdigit() and y[0].isdigit():
            return "value", f"Adjust the value currently set to {x}. The required setting is {y}."
        if y[0] in ('"', "'") and x[0] in ('"', "'") and y[1:-1] and y[1:-1] != x[1:-1] and len(y) < 52:
            return (
                "literal",
                f"The new literal value in place of {x} should read {y[1:-1]}. Keep the surrounding expression.",
            )
        operators = {
            ">": "strictly greater",
            "<": "strictly less",
            ">=": "greater or equal",
            "<=": "less or equal",
            "===": "strict equality",
            "!==": "strict inequality",
            "&&": "both conditions",
            "||": "either condition",
            "??": "nullish fallback",
            "==": "equality",
            "!=": "inequality",
        }
        if x in operators and y in operators:
            return "logic", f"Change the {operators[x]} check to use {operators[y]}."
        if all(re.fullmatch("[a-zA-Z_][a-zA-Z0-9_]{1,39}", k) for k in [x, y]) and x.lower() != y.lower():
            return (
                "api",
                f"Client code here should use the {y} API instead of {x}. Keep all other arguments and control flow.",
            )
    if len(v) == 1 and not u and v[0] in ("!", "?", "await", "const", "async", "return"):
        return "modifier", {
            "!": "Add a non-null assertion or logical negation as appropriate to the expression.",
            "?": "Allow the value to be nullable.",
            "await": "Wait for the asynchronous result here.",
            "const": "Use a compile-time constant here.",
            "async": "Make this callback asynchronous.",
            "return": "Return this expression to the caller.",
        }[v[0]]
    if not v and len(u) == 1 and u[0] in ("!", "?", "await", "async", "const", "return"):
        return "modifier", f"Remove the unnecessary {u[0]} modifier here. Keep the rest of the expression."
    if len(v) == 2 and not u and v[0] == "." and v[1].isidentifier():
        return "member", f"Use the {v[1]} member rather than its enclosing value here."
    if len(u) == 2 and not v and u[0] == "." and u[1].isidentifier():
        return "member", f"Use the enclosing object here. Stop selecting its {u[1]} member."
    if len(v) == 2 and not u and v[1] == ":" and v[0].isidentifier():
        return "member", f"Supply this as a named argument called {v[0]}."
    if not v and len(u) == 2 and u[1] == ":" and u[0].isidentifier():
        return "member", f"Pass {u[0]} positionally here."


def save(p, obj):
    data = json.dumps(obj, ensure_ascii=True, sort_keys=True, indent=2) + "\n"
    if p.exists():
        assert p.read_text() == data, p.name
    else:
        with p.open("x") as out:
            out.write(data)


def select(base, root, name, head, exclude=None):
    data = defaultdict(list)
    old_files = {t["path"] for t in (exclude or []) if t["repo"] == name}
    old_commits = {t["commit"] for t in (exclude or [])}
    old_pairs = {(t["old"], t["expected"]) for t in (exclude or [])}
    for branches in [False, True] if exclude else [False]:
        for rev, before, file, line, a, b in history(root, head, branches=branches):
            task = change(a, b)
            if task and file not in old_files and (a.strip(), b.strip()) not in old_pairs:
                data[rev].append((before, file, line, a, b, *task))
    print(name, "raw revisions", len(data), "edits", sum(map(len, data.values())), flush=True)
    filecounts = Counter()
    kindcounts = Counter()
    approved = []
    seen = set()
    for rev in sorted(
        data, key=lambda x: (x in old_commits, sha(("confirm-v2|" if exclude else "release-v1|") + x))
    ):
        options = list(dict.fromkeys(data[rev]))
        tree = inventory(root, options[0][0])
        later = inventory(root, rev)

        def priority(t):
            return filecounts[t[1]], kindcounts[t[5]], sha(str(t))

        for before, file, line, a, b, kind, instruction in sorted(options, key=priority):
            if exclude and (filecounts[file] or Path(file).suffix not in {".ts", ".tsx", ".dart"}):
                continue
            if file not in tree or file not in later or (a.strip(), b.strip()) in seen:
                continue
            src = body(root, tree[file])
            post = body(root, later[file])
            if (
                not src
                or not post
                or len(src.splitlines()) < line
                or src.splitlines()[line - 1].rstrip() != a
            ):
                continue
            if post.splitlines().count(b) <= src.splitlines().count(b) or post.splitlines().count(
                a
            ) >= src.splitlines().count(a):
                continue
            if len(src.splitlines()) < 8 or len(src.splitlines()) > 1100:
                continue
            selected = dict(
                repo=name,
                base=before,
                commit=rev,
                path=file,
                line=line,
                kind=kind,
                instruction=instruction,
                blob=tree[file],
                after=later[file],
                old=a.strip(),
                expected=b.strip(),
            )
            approved.append(selected)
            filecounts[file] += 1
            kindcounts[kind] += 1
            seen.add((a.strip(), b.strip()))
            break
        if len(approved) == (10 if exclude else 29):
            break
        time.sleep(0.035)
    print(name, "eligible", len(approved), "files", len(filecounts), "kinds", dict(kindcounts), flush=True)
    save(base / "sealed" / (name + ".json"), approved)


if __name__ == "__main__":
    os.umask(0o077)
    base = Path(sys.argv[1]).resolve()
    root = Path(sys.argv[2]).resolve()
    repos = project_names(root)
    (base / "sealed").mkdir(mode=0o700, parents=True, exist_ok=True)
    heads = {k: git(root / k, "rev-parse", "--verify", "HEAD").decode().strip() for k in repos}
    save(base / "heads.json", heads)
    for name in repos:
        select(base, root / name, name, heads[name])
