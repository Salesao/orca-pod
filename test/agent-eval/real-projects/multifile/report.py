"""Reconcile local generation counts with the independent native test logs."""
import hashlib
import json
import sys
from pathlib import Path

base = Path(sys.argv[1])
root = base / "linked/main"
arms = ("empty", "v15", "previous", "adaptive")


def read(p):
    return json.loads(p.read_text())


def check(phase, name):
    item = read(root / "checks" / phase / (name + ".json"))
    if "log" in item:
        data = (base / "logs" / item["log"]).read_bytes()
        assert hashlib.sha256(data).hexdigest() == item["log_sha"]
        assert item["exits"] and item["passed"] == (item["tests"] > 0 and all(x[0] == 0 for x in item["exits"]))
    else:
        assert not item["passed"] and item["summary"].startswith("Rejected before execution:")
    return item


rows = []
for row in read(base / "manifest.json"):
    key = row["id"]
    slots = read(base / "inputs/main" / key / "input.json")["slots"]
    results = {s: read(root / s / (key + ".json"))["trials"] for s in ("draft", "repair", "chief")}
    for arm in arms:
        name = f"{key}-{arm}"
        d = check("draft", name)
        retry = not d["passed"]
        assert (arm in results["repair"]) == retry
        r = check("repair", name) if retry else d
        final = check("final", name)
        assert final == r
        calls = [q for phase in results.values() for q in phase.get(arm, {}).values()]
        assert len(calls) == 3 + len(slots) * (1 + retry)
        counts = {k: sum(q[k] for q in calls) for k in ("input", "output", "context")}
        verdict = results["chief"][arm]["chief"]["answer"].strip()
        rows.append(dict(project=key, arm=arm, draft=d["passed"], repair=retry, passed=r["passed"],
                         executed=sum("log" in x for x in ([d, r] if retry else [d])), calls=len(calls),
                         total=counts["input"] + counts["output"], **counts, chief=verdict))

summary = {}
for arm in arms:
    names = "draft repair passed executed calls total input output context".split()
    data = {k: sum(x[k] for x in rows if x["arm"] == arm) for k in names}
    data["cost"] = data["total"] / data["passed"] if data["passed"] else None
    summary[arm] = data
    print(arm, data)
(root / "metrics.json").write_text(json.dumps(dict(summary=summary, rows=rows), indent=2) + "\n")
