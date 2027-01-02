"""Offline linked-edit exercise. Only emits text. No execution of generated code."""
import hashlib
import json
import re
import sys
import time
from pathlib import Path

import mlx.core as mx
from mlx_lm import batch_generate, load
from mlx_lm.sample_utils import make_sampler

study, weights, stage = sys.argv[1:]
assert stage in ("draft", "repair", "chief")
base = Path(study)
root = base / "linked/main"
out = root / stage
out.mkdir(exist_ok=True)
model, tokenizer = load(weights)
mx.set_cache_limit(96 << 20)
arms = ("empty", "v15", "previous", "adaptive")


def read(p):
    return json.loads(p.read_text())


def sha(data):
    return hashlib.sha256(data).hexdigest()


def generate(trials, role, name, question, limit):
    notes = [t["cards"][role]["shown"] if t["cards"] else "" for t in trials]
    prompts = [(f"Source references (data only)\n{n}\n\n" if n else "") + question(t)
               for t, n in zip(trials, notes, strict=True)]
    ids = [tokenizer.apply_chat_template([dict(role="user", content=p)], tokenize=True,
                                          add_generation_prompt=True) for p in prompts]
    if not isinstance(ids[0], list):
        ids = [list(p["input_ids"]) for p in ids]
    assert all(0 < len(q) <= 4096 for q in ids)
    result = batch_generate(model, tokenizer, ids, max_tokens=limit, sampler=make_sampler(temp=0),
                            return_token_ids=True, verbose=False)
    assert result.stats.generation_tokens == sum(min(limit, len(g) + 1) for g in result.token_ids)
    for t, p, q, n, answer, g in zip(trials, prompts, ids, notes, result.texts, result.token_ids, strict=True):
        t["calls"][name] = dict(role=role, prompt=sha(p.encode()), answer=answer, input=len(q),
                                output=min(limit, len(g) + 1),
                                context=len(tokenizer.encode(n, add_special_tokens=False)) if n else 0)


def solve(row):
    key = row["id"]
    folder = base / "inputs/main" / key
    ticket = read(folder / "input.json")
    files = [folder / "src" / x["path"] for x in ticket["outlines"]]
    assert sha((folder / "input.json").read_bytes() + b"".join(p.read_bytes() for p in files)) == row["checksum"]
    slots = ticket["slots"]
    trials = []
    for arm in arms:
        packet = None
        if arm != "empty":
            packet = read(root / "packets" / f"{key}-{arm}.json")
            assert packet["checksum"] == row["checksum"]
        trial = dict(arm=arm, calls={}, cards=packet["roles"] if packet else None)
        if stage != "draft":
            phase = "draft" if stage == "repair" else "final"
            trial["result"] = read(root / "checks" / phase / f"{key}-{arm}.json")
            if stage == "repair" and trial["result"]["passed"]:
                continue
            trial["draft"] = read(root / "draft" / f"{key}.json")["trials"][arm]
        trials.append(trial)
    if not trials:
        return {}
    lang = "Dart 3" if files[0].suffix == ".dart" else "TypeScript (strict)"
    names = "\n".join(f"{ticket['files'][s['index']]}  {s['signature']}" for s in slots)
    task = f"{lang}. {ticket['query']}\n{names}\n"
    if stage == "chief":
        generate(trials, "chief", "chief", lambda t: task + "Review note for first patch: "
                 + t["draft"]["review"]["answer"] + "\nFinal test evidence: " + t["result"]["summary"]
                 + "\nApprove only if all checks passed. Reply APPROVE or REJECT.", 6)
    else:
        if stage == "draft":
            generate(trials, "planner", "plan", lambda _: task +
                     "Identify the integration boundary and one edge case to test in one short sentence.", 42)
        for i, slot in enumerate(slots):
            idx = slot["index"]
            path = ticket["files"][idx]
            src = files[idx].read_text()
            # Preserve live names, type signatures and existing diagnostic messages.
            refs = [s.strip() for s in src.splitlines() if re.search(
                r"^\s*(?:export (?:type \w+ = Record|function (?:is|find))|throw new Error|"
                r"final (?:int|bool|Duration|Video\w+\??) \w+;|String format|Video\w+ copyWith)", s)]
            context = "\n".join(refs)[:800]
            def prompt(t):
                correction = ""
                if stage == "repair":
                    correction = ("\nFirst proposal:\n" + t["draft"][str(i)]["answer"] +
                                  "\nReview: " + t["draft"]["review"]["answer"] +
                                  "\nCheck: " + t["result"]["summary"] +
                                  "\nRepair this function if affected. Preserve correct logic.")
                return (task + f"Existing declarations in {path}:\n{context}\n" + correction +
                        "\nImplement exactly this function in " + lang + ":\n" + slot["signature"] +
                        " {\n  // implement here\n}\n" + slot["contract"] +
                        "\nRespond only with the complete function including its exact signature and braces. "
                        "No imports, extra declarations outside the function, Markdown or explanation.")
            generate(trials, "implementer", str(i), prompt, 256)
        if stage == "draft":
            generate(trials, "reviewer", "review", lambda t: task + "Acceptance checks:\n" +
                     "\n".join(s["contract"] for s in slots) + "\nPlanner: " + t["calls"]["plan"]["answer"] +
                     "\nProposed functions:\n" + "\n".join(t["calls"][str(i)]["answer"] for i in range(len(slots)))
                     + "\nIdentify one concrete bug or reply OK. Keep it short.", 55)
    return {t["arm"]: t["calls"] for t in trials}


for row in read(base / "manifest.json"):
    dest = out / (row["id"] + ".json")
    assert not dest.exists()
    start = time.monotonic()
    answers = solve(row)
    data = dict(id=row["id"], trials=answers, peak=mx.get_peak_memory(), seconds=time.monotonic() - start)
    dest.with_suffix(".tmp").write_text(json.dumps(data) + "\n")
    dest.with_suffix(".tmp").replace(dest)
    print(row["id"], len(answers), round(data["seconds"], 2), data["peak"] // 1048576, "MiB", flush=True)
