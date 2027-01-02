"""Convert only explicit token requirements. Never consult a postimage or the judge."""
import json
import re
import subprocess
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[3] / "skills/orca-pod/scripts/exact-edit.mjs"


def check(job, candidates=()):
    result = subprocess.run(
        ["node", str(SCRIPT)], input=json.dumps([dict(job, candidates=candidates)]),
        text=True, capture_output=True, timeout=15, check=True,
    )
    return json.loads(result.stdout)[0]


def contract(line, request):
    match = re.fullmatch(
        r"Client code here should use the (\w+) API instead of (\w+)\. Keep all other arguments and control flow\.",
        request,
    )
    if match:
        return {"kind": "identifier", "line": line, "from": match[2], "to": match[1]}
    match = re.fullmatch(
        r"""The new literal value in place of ('.*?'|".*?") should read (.*)\. Keep the surrounding expression\.""",
        request,
    )
    if match:
        quote = match[1][0]
        return {"kind": "literal", "line": line, "from": match[1], "to": quote + match[2] + quote}
    return None
