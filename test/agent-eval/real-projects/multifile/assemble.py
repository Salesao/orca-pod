"""Assemble inspected single-function responses in fresh copies. Never execute them."""
import hashlib
import json
import shutil
import sys
import textwrap
from pathlib import Path


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def extract(answer, signature):
    lines = answer.strip().splitlines()
    if lines and lines[0].startswith("```") and lines[-1].strip() == "```":
        lines = lines[1:-1]
    code = "\n".join(lines).strip()
    if not code.startswith(signature) or not code[len(signature):].lstrip().startswith("{"):
        raise ValueError(f"Expected exact signature: {signature}")
    body = code[len(signature):].strip()
    if not body.endswith("}") or body.count("{") != body.count("}"):
        raise ValueError("Missing or unbalanced function braces")
    level = 0
    for i, ch in enumerate(body):
        if ch in "{}":
            level += 1 if ch == "{" else -1
            if level < 0 or level == 0 and i != len(body) - 1:
                raise ValueError("Multiple declarations outside the specified function")
    return code


def assemble(source, ticket, calls, dest):
    files = [source / name for name in ticket["files"]]
    assert len(set(files)) == len(files) >= 2
    assert all(f.resolve().is_relative_to(source.resolve()) for f in files)
    assert all(not f.is_symlink() for f in source.rglob("*"))
    values = [f.read_text() for f in files]
    for i, slot in enumerate(ticket["slots"]):
        idx = slot["index"]
        code = extract(calls[str(i)]["answer"], slot["signature"])
        text = values[idx]
        # Rewire callers in the parent only. A generated body may itself
        # contain the old expression and must remain byte-identical.
        if slot["wiring"]:
            old, new = slot["wiring"]
            assert text.count(old) == 1
            text = text.replace(old, new)
        start, end = slot["start"], slot["end"]
        if start is None:
            text = text.rstrip() + "\n\n" + code + "\n"
        else:
            assert text.count(start) == text.count(end) == 1
            text = text[:text.index(start)] + textwrap.indent(code, slot["indent"]) + "\n\n" + text[text.index(end):]
        values[idx] = slot["pre"] + text
    assert all(value != f.read_text() for f, value in zip(files, values))
    shutil.copytree(source, dest)
    for name, value in zip(ticket["files"], values, strict=True):
        (dest / name).write_text(value)
    return {name: digest(dest / name) for name in ticket["files"]}


if __name__ == "__main__":
    base, phase = Path(sys.argv[1]), sys.argv[2]
    assert phase in ("draft", "repair")
    root = base / "linked/main"
    records = {}
    for row in json.loads((base / "manifest.json").read_text()):
        key = row["id"]
        folder = base / "inputs/main" / key
        ticket = json.loads((folder / "input.json").read_text())
        data = json.loads((root / phase / (key + ".json")).read_text())
        for arm, calls in data["trials"].items():
            assert arm in ("empty", "v15", "previous", "adaptive")
            name = f"{key}-{arm}"
            try:
                records[name] = dict(files=assemble(folder / "src", ticket, calls, root / "proposals" / phase / name))
            except ValueError as exc:
                records[name] = dict(rejected=str(exc))
                print(name, str(exc))
    (root / f"{phase}-index.json").write_text(json.dumps(records, indent=2) + "\n")
