"""Independent, post-run judge. No access to this module or expected lines is needed by solve.py."""

import collections
import hashlib
import itertools
import json
import math
import subprocess
import sys
from pathlib import Path

import tree_sitter_typescript as ts
from tree_sitter import Language, Parser

study, dart, config, split, stage = sys.argv[1:6]
base = Path(study)
folder = base / stage / split
read = lambda p: json.loads(p.read_text())
sha = lambda s: hashlib.sha256(s.encode()).hexdigest()
gold = read(base / "sealed" / "judge.json")
cases = [r for r in read(base / "manifest.json") if r["split"] == split]
arms = ["empty", "v15", "previous", "adaptive", "graph"]
if stage == "anchor":
    arms.append("anchor")
elif stage in {"confirm", "strict", "preview"}:
    arms = ["empty", "v15", "previous", "anchor"]
parsers = {".ts": Parser(Language(ts.language_typescript())), ".tsx": Parser(Language(ts.language_tsx()))}
dart_sources = {}
syntax = {}


def check(s, suffix):
    key = suffix + sha(s)
    if suffix == ".dart":
        dart_sources[key] = s
    elif key not in syntax:
        syntax[key] = not parsers[suffix].parse(s.encode()).root_node.has_error
    return key


rows = []
for row in cases:
    key = row["id"]
    c = gold[key]
    p = base / "inputs" / split / key
    ext = Path(c["path"]).suffix
    src = (p / "src" / c["path"]).read_text()
    i = c["line"] - 1
    original = src.splitlines(keepends=True)
    assert original[i].strip() == c["old"]

    def apply(replacement, original=original, i=i):
        lines = original.copy()
        old_line = lines[i]
        if replacement:
            lines[i] = (
                old_line[: len(old_line) - len(old_line.lstrip())]
                + replacement
                + ("\n" if old_line.endswith("\n") else "")
            )
        return "".join(lines)

    original_key = check(src, ext)
    gold_key = check(apply(c["expected"]), ext)
    result = read(folder / "answers" / (key + ".json"))
    if stage == "anchor":
        # Compare the new open rerun with the original immutable control artifacts.
        original_dir = base / "check" / split
        previous = read(original_dir / "answers" / (key + ".json"))
        assert previous["id"] == key
        result["answers"] = previous["answers"] + result["answers"]
    assert key == result["id"] and [t["arm"] for t in result["answers"]] == arms
    for t in result["answers"]:
        arm = t["arm"]
        source = original_dir if stage == "anchor" and arm != "anchor" else folder
        candidate = (source / "mutations" / (key + "-" + arm + ext)).read_text()
        assert sha(candidate) == t["hash"] and candidate == apply(t["patch"])
        a = t["calls"]
        assert set(a) - {"retry"} == {"planner", "implementer", "reviewer", "chief"}
        packet = read(source / "packets" / (key + "-" + arm + ".json")) if arm != "empty" else {}
        card = packet.get("roles", {}).get("implementer", {})
        hits = card.get("included", [])
        exact = t["patch"] == c["expected"]
        record = dict(
            id=key,
            repo=row["repo"],
            arm=arm,
            work=row["work"],
            kind=c["kind"],
            input=sum(k["input"] for k in a.values()),
            output=sum(k["output"] for k in a.values()),
            context=sum(k["context"] for k in a.values()),
            first=t["first"] == c["expected"],
            exact=exact,
            located=t["located"],
            disagreement=t["disagreement"],
            validVote=t["verdict"] in ("A", "B"),
            changed=t["changed"],
            syntax=check(candidate, ext),
            parent=original_key,
            gold=gold_key,
            found=any(v["matched"] for v in hits),
            top=bool(hits and hits[0]["matched"]),
            graph=any(v["graph"] for v in hits),
            structural=card.get("graph") == "structural",
            skipped=card.get("skip", False),
            cards=len(hits),
            ms=round(packet.get("ms", 0)),
            searchMs=round(packet.get("searchMs", 0)),
            candidate=t["hash"],
            target=gold_key[len(ext) :],
        )
        record["retry"] = "retry" in a
        record["total"] = record["input"] + record["output"]
        rows.append(record)
if dart_sources:
    proc = subprocess.run(
        [dart, "--packages=" + config, str(Path(__file__).with_name("syntax.dart"))],
        input="".join(json.dumps(s) + "\n" for s in dart_sources.values()),
        text=True,
        stdout=subprocess.PIPE,
        check=True,
    )
    errors = proc.stdout.splitlines()
    assert len(errors) == len(dart_sources)
    syntax.update({k: int(n) == 0 for k, n in zip(dart_sources, errors)})
for r in rows:
    for k in ("syntax", "parent", "gold"):
        r[k] = syntax[r[k]]
    r["success"] = r["syntax"] and r["exact"] and r["changed"]
    r["joint"] = r["success"] and r["located"]
    r["tokens"] = r["total"]
    if r["success"]:
        assert r["target"] == r["candidate"]
assert len(rows) == len(cases) * len(arms)


def totals(group):
    keys = "success exact joint located first syntax parent gold validVote disagreement changed input output retry context total skipped top found graph structural cards ms searchMs".split()
    d = {k: sum(r[k] for r in group) for k in keys}
    d.update(count=len(group), cost=round(d["total"] / max(1, d["success"]), 2))
    return d


def by_arm(rows):
    return {arm: totals([r for r in rows if r["arm"] == arm]) for arm in arms}


repos = sorted({r["repo"] for r in rows})
overall = by_arm(rows)
per_repo = {name: by_arm([r for r in rows if r["repo"] == name]) for name in repos}


def compare(a, b):
    # Enumerate all ordered 4-of-4 cluster draws. Pair the same tasks on each draw.
    samples = collections.defaultdict(list)
    for draw in itertools.product(repos, repeat=len(repos)):

        def count(arm, metric, draw=draw):
            return sum(per_repo[repo][arm][metric] for repo in draw)

        for metric in ["success", "joint", "located", "first", "syntax"]:
            samples[metric].append((count(a, metric) - count(b, metric)) / count(b, "count"))
        cost = lambda arm: count(arm, "total") / max(1, count(arm, "success"))
        samples["ratio"].append(cost(a) / cost(b))

    def interval(x):
        return [round(sorted(x)[math.ceil(len(x) * p) - 1], 5) for p in [0.025, 0.975]]

    z = {k: interval(v) for k, v in samples.items()}
    keyed = lambda arm: {t["id"]: t for t in rows if t["arm"] == arm}
    left, right = keyed(a), keyed(b)
    lose = [k for k in left if right[k]["success"] and not left[k]["success"]]
    win = [k for k in left if left[k]["success"] and not right[k]["success"]]
    return dict(
        saving=round(1 - overall[a]["cost"] / overall[b]["cost"], 5), interval=z, losses=lose, wins=win
    )


report = dict(
    arms=overall,
    projects=per_repo,
    work={w: by_arm([r for r in rows if r["work"] == w]) for w in sorted({r["work"] for r in rows})},
    comparison={a + "-" + b: compare(a, b) for a in arms[3:] for b in ("v15", "previous", "empty")},
    peak=max(read(p)["peak"] for p in (folder / "answers").glob("*.json")),
)
for k, v in overall.items():
    print(
        k,
        *[
            str(f) + "=" + str(v[f])
            for f in ("success", "joint", "located", "first", "gold", "syntax", "cost", "top", "graph")
        ],
    )
for file, obj in [("paired.json", rows), ("metrics.json", report)]:
    (folder / file).write_text(json.dumps(obj, indent=2) + "\n")
