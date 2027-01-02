#!/bin/bash
# Invoke from a new native-cycle directory alongside the prepared lab directory.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
results=$(pwd)
[[ ${results##*/} == native-cycle ]] || exit 2
lab=$(cd ../lab && pwd)
mkdir -p tmp home cache events
clean() {
  env -i HOME="$results/home" TMPDIR="$results/tmp" XDG_CACHE_HOME="$results/cache" PATH="$PATH" LANG=en_US.UTF-8 "$@"
}
for group in "$@"; do
  case "$group" in
    external) setups='R:common Q:common Q:native R:native' ;;
    diagnostic) setups='R:transport Q:transport Q:hint' ;;
    orca) setups='v15-basic:common new-basic:common new-local:common v15-local:common new-basic:native v15-basic:native v15-local:native new-local:native' ;;
    adapter) setups='v15-basic:transport new-basic:transport new-local:transport v15-local:transport new-basic:transport-native v15-basic:transport-native v15-local:transport-native new-local:transport-native' ;;
    answer) clean node "$here/answer.mjs"; continue ;;
    score) clean node "$here/score.mjs"; continue ;;
    *) exit 2 ;;
  esac
  for setup in $setups; do
    engine=${setup%:*}
    series=${setup#*:}
    for key in a b c; do
      result=events/$series-$engine-$key
      [[ ! -e $result.jsonl ]] || exit 3
      echo "$(date -u '+%FT%TZ') starting $result"
      if [[ $engine == R || $engine == Q ]]; then
        venv=RA
        if [[ $engine == Q ]]; then venv=Q; fi
        clean "$lab/bench/$venv/bin/python" -B "$here/external.py" "$engine" "$series" "$key" >"$result.jsonl" 2>"$result.err"
      else
        clean node "$here/orca.mjs" "$engine" "$series" "$key" >"$result.jsonl" 2>"$result.err"
      fi
    done
  done
done
