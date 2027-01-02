#!/bin/sh
# Usage: sh reproduce.sh /absolute/path/to/OrcaPod-Memory-Results replay|fresh
set -eu
umask 077
D=$(cd "$(dirname "$0")" && pwd)
R=$(cd "${1:?Supply the existing isolated results root}" && pwd)
L=$R/lab
A=$R/native-mobile
PY=$L/bench/collect/bin/python
SDK=${FLUTTER_SDK:-$(cd "$(dirname "$(command -v flutter)")/.." && pwd)}
rev=9584c6713b324636289d067944a46fd6b49df14b
test "$(basename "$R")" = OrcaPod-Memory-Results
test -x "$PY" && test -x "$L/graphify/bin/graphify" && test -d "$SDK/bin/cache"
case "${2:-}" in
  replay|fresh) ;;
  *) echo 'Select replay or fresh' >&2; exit 2 ;;
esac
test -f "$A/locks/package-lock.json" && test -f "$A/locks/pubspec.lock"
test -d "$A/scratch"
work=$(mktemp -d "$A/scratch/repeat.XXXXXX")
X=$work/OrcaPod-Memory-Results
N=$X/native-mobile
mkdir -p "$X/agents" "$N/lab/home" "$N/lab/widgets" "$N/lab/rn" "$N/logs" "$N/scratch" "$N/checks"
printf 'New evidence directory %s\n' "$N" >&2
ln -s "$L" "$X/lab"
cp "$R/agents/model.json" "$X/agents/"
cp -R "$A/locks" "$N/"
export HOME=$N/lab/home TMPDIR=$N/scratch XDG_CACHE_HOME=$N/lab/home/cache
export PYTHONDONTWRITEBYTECODE=1 CI=true DO_NOT_TRACK=1 DART_SUPPRESS_ANALYTICS=true FLUTTER_SUPPRESS_ANALYTICS=true
export PUB_CACHE=$HOME/pub
test "$(git -C "$SDK" rev-parse HEAD)" = "$rev"
git clone --shared --no-checkout --no-tags --quiet "$SDK" "$N/lab/flutter"
git -C "$N/lab/flutter" checkout HEAD -- packages bin
git -C "$N/lab/flutter" tag 3.47.4 HEAD
cp -cR "$SDK/bin/cache" "$N/lab/flutter/bin/"
export PATH="$N/lab/flutter/bin:$L/graphify/bin:$PATH"
cp "$D/package.json" "$D/babel.config.js" "$N/locks/package-lock.json" "$N/lab/rn/"
cp "$D/pubspec.yaml" "$N/locks/pubspec.lock" "$N/lab/widgets/"
(cd "$N/lab/rn" && env -i HOME="$HOME" TMPDIR="$TMPDIR" PATH="$PATH" npm ci --ignore-scripts --no-audit --no-fund) >"$N/logs/npm.log" 2>&1
(cd "$N/lab/widgets" && flutter --no-version-check pub get --enforce-lockfile) >"$N/logs/pub.log" 2>&1
if [ "$2" = replay ]; then
  cp "$A/frozen.json" "$N/"
  for group in inputs oracle retrieval graphs prompts trials; do cp -R "$A/$group" "$N/"; done
else
  for stage in prepare graph retrieve; do "$PY" "$D/driver.py" "$X" "$stage"; done
fi
"$PY" "$D/widgets.py" "$X" calibration
"$PY" "$D/driver.py" "$X" freeze
for i in 0 1 2 3; do
  if [ "$2" = fresh ]; then "$PY" "$D/driver.py" "$X" solve "$i"; fi
  "$PY" "$D/widgets.py" "$X" "round-$i"
done
"$PY" "$D/summarize.py" "$X" >"$N/summary.json"
if [ "$2" = replay ]; then
  "$PY" - "$A" "$N" <<'PY'
import json
from pathlib import Path
import sys
a, b = map(Path, sys.argv[1:])
def check(name, fields):
    left, right = (json.loads((root / name).read_bytes()) for root in [a, b])
    for key in fields:
        assert left[key] == right[key], (name, key)
check('prompts.lock', ['hashes'])
for i in ['calibration', 'round-0', 'round-1', 'round-2', 'round-3']:
    check('checks/' + i + '.json', ['scores'])
check('summary.json', ['allAttempts', 'pilot', 'repeats'])
print('Matched all scores, source hashes and paired comparisons.')
PY
fi
printf '%s\n' "$N/summary.json"
