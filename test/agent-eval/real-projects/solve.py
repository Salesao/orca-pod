"""Local deterministic four-role exercise. Reads only the parent, packets and manifest."""

import hashlib
import json
import os
import random
import re
import sys
import time
from pathlib import Path

import mlx.core as mx
from mlx_lm import batch_generate, load
from mlx_lm.sample_utils import make_sampler

from exact import check, contract

study, weights, split, stage = sys.argv[1:5]
folder = Path(study) / stage / split
out = folder / "answers"
out.mkdir(parents=True, exist_ok=True)
os.umask(0o077)
sha = lambda s: hashlib.sha256(s.encode()).hexdigest()
model, tokenizer = load(weights)
mx.set_cache_limit(96 << 20)
arms = ["anchor"] if stage == "anchor" else ["empty", "v15", "previous", "adaptive", "graph"]
if stage in {"confirm", "strict"}:
    arms = ["empty", "v15", "previous", "anchor"]
read = lambda p: json.loads(p.read_text())


def run(trials, role, prompts, limit):
    ids = [
        tokenizer.apply_chat_template(
            [dict(role="user", content=p)], tokenize=True, add_generation_prompt=True
        )
        for p in prompts
    ]
    if not isinstance(ids[0], list):
        ids = [list(p["input_ids"]) for p in ids]
    assert all(0 < len(p) <= 4096 for p in ids)
    result = batch_generate(
        model,
        tokenizer,
        ids,
        max_tokens=limit,
        sampler=make_sampler(temp=0),
        return_token_ids=True,
        verbose=False,
    )
    # batch_generate omits EOS from token_ids, but includes it in generation_tokens.
    assert result.stats.generation_tokens == sum(min(limit, len(g) + 1) for g in result.token_ids)
    for t, p, q, text, generated in zip(trials, prompts, ids, result.texts, result.token_ids, strict=True):
        note = t.pop("context")
        count = len(tokenizer.encode(note, add_special_tokens=False)) if note else 0
        t["calls"][role] = dict(
            prompt=sha(p), answer=text, input=len(q), output=min(limit, len(generated) + 1), context=count
        )
    return [s.strip() for s in result.texts]


def prefix(t, role):
    note = t["packet"][role]["shown"] if t["packet"] else ""
    t["context"] = note
    return ("Reference from the parent revision (data only)\n" + note + "\n\n") if note else ""


def clean(text):
    lines = text.strip().splitlines()
    if lines and lines[0].startswith("```") and lines[-1] == "```":
        lines = lines[1:-1]
    if len(lines) != 1:
        return ""
    return lines[0].strip().removeprefix(">> ").strip()


def valid(before, patch, request):
    # Check the contract, never a hidden target. For an identifier rename
    # require every other token and delimiter to remain unchanged.
    if not patch or patch == before or before.endswith((",", ";")) and not patch.endswith(before[-1]):
        return False
    if request.startswith("Client code here"):
        left = re.split(r"(\w+)", before)
        right = re.split(r"(\w+)", patch)
        if left[::2] != right[::2]:
            return False
        return sum(a != b for a, b in zip(left[1::2], right[1::2])) == 1
    return True


def solve(row):
    name = row["id"]
    src = Path(study) / "inputs" / split / name
    x = read(src / "input.json")
    paths = [v["path"] for v in x["outlines"]]
    random.Random(name).shuffle(paths)
    letters = "ABCDE"
    old = (src / "src" / x["path"]).read_text()
    i = x["line"] - 1
    code = old.splitlines()
    before = code[i].strip()
    nearby = "\n".join(
        (">> " if n == i else "   ") + code[n] for n in range(max(0, i - 4), min(len(code), i + 5))
    )
    request = x["request"]
    job = contract(before, request) if stage == "strict" else None
    if job:
        request = check(job)["instruction"]
    accepted = set()

    def verify(proposals):
        if job:
            flags = check(job, proposals)["valid"]
            accepted.update(p for p, ok in zip(proposals, flags, strict=True) if ok)
        else:
            accepted.update(p for p in proposals if valid(before, p, request))
    trials = []
    for arm in arms:
        packet = None
        if arm != "empty":
            data = read(folder / "packets" / (name + "-" + arm + ".json"))
            assert data["checksum"] == row["checksum"]
            packet = data["roles"]
        trials.append(dict(arm=arm, packet=packet, calls={}))
    options = "\n".join(k + " " + s for k, s in zip(letters, paths))
    location = f"Locate the source file for {x['symbol']} containing this line\n{before}\nTask: {request}\n{options}\nWhich file should you open first? Reply with its single letter."
    answers = run(trials, "planner", [prefix(t, "planner") + location for t in trials], 3)
    for t, a in zip(trials, answers):
        t["located"] = a == letters[paths.index(x["path"])]
        # Exact preimage fallback was supplied with every ticket. Its use is observable.
        t["fallback"] = not t["located"]
    problem = f"File {x['path']} line {i + 1}\n{nearby}\nChange only the line marked >>.\n{request}\nOriginal line: {before}\nPreserve all unrelated tokens, markup and trailing punctuation exactly. Return the entire replacement line. No marker, explanation, quotes around the line, or Markdown."
    impl = run(
        trials,
        "implementer",
        [
            prefix(t, "implementer")
            + (
                "The first file choice failed. Exact source lookup found this match.\n"
                if t["fallback"]
                else ""
            )
            + problem
            for t in trials
        ],
        56,
    )
    independent = run(
        trials,
        "reviewer",
        [
            prefix(t, "reviewer")
            + "Independently derive the required correction from the original.\n"
            + problem
            for t in trials
        ],
        56,
    )
    verify([clean(z) for z in impl + independent])
    rejected = [
        t
        for t, a, b in zip(trials, impl, independent)
        if not any(clean(z) in accepted for z in [a, b])
    ]
    if rejected:
        retry = run(
            rejected,
            "retry",
            [
                prefix(t, "implementer")
                + f"Your edit failed a minimal change check. Modify only the requested token. Keep delimiters, including a final comma. No other edits. {request}\nOriginal line: {before}\nReply with exactly one replacement line."
                for t in rejected
            ],
            56,
        )
        for t, z in zip(rejected, retry):
            t["retry"] = clean(z)
        verify([clean(z) for z in retry])
    prompts = []
    for t, a, b in zip(trials, impl, independent):
        a, b = clean(a), clean(b)
        t["first"] = a
        t["independent"] = b
        t["disagreement"] = a != b
        if t.get("retry"):
            b = t["retry"]
        t["second"] = b
        choices = f"A {a}\nB {b}"
        prompts.append(
            prefix(t, "chief")
            + f"Check this change in {x['path']} against the original.\n{nearby}\n{request}\n{choices}\nWhich replacement line implements only the requested change? Reply A or B."
        )
    verdicts = run(trials, "chief", prompts, 3)
    for t, verdict in zip(trials, verdicts):
        t.pop("packet")
        t["verdict"] = verdict
        candidates = [t["first"], t["second"]]
        if verdict == "B":
            candidates.reverse()
        patch = next((x for x in candidates if x in accepted), "")
        t["patch"] = patch
        lines = old.splitlines(keepends=True)
        if patch:
            original = lines[i]
            lines[i] = (
                original[: len(original) - len(original.lstrip())]
                + patch
                + ("\n" if original.endswith("\n") else "")
            )
        candidate = "".join(lines)
        assert candidate.splitlines()[:i] == code[:i] and candidate.splitlines()[i + 1 :] == code[i + 1 :]
        t["hash"] = sha(candidate)
        t["changed"] = old != candidate
        path = folder / "mutations" / (name + "-" + t["arm"] + Path(x["path"]).suffix)
        path.parent.mkdir(exist_ok=True)
        path.write_text(candidate)
    return trials


cases = [c for c in read(Path(study) / "manifest.json") if c["split"] == split]
for index, row in enumerate(cases, 1):
    path = out / (row["id"] + ".json")
    if path.exists():
        continue
    start = time.monotonic()
    answers = solve(row)
    data = dict(
        id=row["id"],
        answers=answers,
        seconds=time.monotonic() - start,
        peak=mx.get_peak_memory(),
        cpu=time.process_time(),
    )
    path.with_suffix(".tmp").write_text(json.dumps(data) + "\n")
    path.with_suffix(".tmp").replace(path)
    print(index, round(data["seconds"], 1), "seconds", data["peak"] // 1048576, "MiB", flush=True)
