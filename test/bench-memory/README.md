# Isolated memory experiments

Run from the checkout on the macOS CPU test host with Node 24 and Python 3.13. The benchmark dependencies are separate from the product. All writable workspaces, labels and results belong outside Git. Set TEST_MODEL_ASSETS to an already verified test-only directory containing the ONNX runtime and the multilingual E5 small Q8 model. Use a fresh results directory even when repeating a previous experiment. Never copy a real memory database or settings into this directory.

## Preparation

```sh
set -eu
umask 077
C="$PWD"
S="$C/test/bench-memory"
K="$(cd ../OrcaPod-Memory-Goal && pwd)"
R="$(mktemp -d "$C/../memory-lab.XXXXXX")"
L="$R/lab/bench"
A="$R/lab/OrcaPod-Memory-Research-v1.5.0"
B="$R/bench"
export HOME="$L/home" TMPDIR="$L/tmp" XDG_CACHE_HOME="$L/.cache"
export ORCA_MODEL_HOME="$R/lab/home/.orca-pod/models-v1"
mkdir -p "$HOME" "$TMPDIR" "$XDG_CACHE_HOME" "$L/datasets" "$R/lab/source"
mkdir -p "$B/cache" "$B/public/main" "$B/public/rumba-retry" "$B/cedar"
mkdir -p "$ORCA_MODEL_HOME/models"
cp -R "$TEST_MODEL_ASSETS/runtime" "$ORCA_MODEL_HOME/"
cp -R "$TEST_MODEL_ASSETS/models/G_E5" "$ORCA_MODEL_HOME/models/"
git -C "$C" archive 3b93a01feb79c6955bcd15ba1d22ca5beb60c64f | tar -xf - -C "$R/lab/source"
unzip -nq "$K/evidence/OrcaPod-Memory-Research-v1.5.0.zip" -d "$R/lab"
(cd "$A" && shasum -a 256 -c SHA256SUMS)
cd "$L"
for env in Q R RA collect; do
  python3.13 -m venv "$env"
  lock="$S/$env.lock"
  if [ "$env" = R ]; then lock="$A/historical/reme/R.lock"; fi
  "$env/bin/pip" install --only-binary=:all: -r "$lock"
  "$env/bin/pip" check >"$B/$env.check"
  "$env/bin/pip" freeze >"$B/$env.lock"
done
node "$S/setup-external.mjs" "$A" "$L" >"$B/adapters.sha"
node "$S/prepare-stories.mjs" "$L/stories" >"$B/stories-manifest.json"
(cd "$L/datasets" && python3.13 "$S/fetch.py" >"$B/datasets-pinned.jsonl")
collect/bin/python -B "$S/vibe.py" >"$B/vibe.json"
```

The optional second argument of prepare-stories.mjs is a prior private oracle/seed file. Use it for exact replays only. A replay cannot count as new independent evidence. The download phase uses public benchmark revisions. The integrity evaluator and official scoring script are checked against SHA-256 before use. Vibe inventory processing downloads only the manifest if absent, reads five public metadata fields and imports no trajectories. Perform installation and public downloads before accessing any private repository.

## Offline runs

```sh
cd "$L"
for e in new-basic new-local new-always; do
  collect/bin/python "$S/measure.py" "$e" dev 1
done
for e in new-basic new-local v15-basic v15-local Q0 R Q1; do
  collect/bin/python "$S/measure.py" "$e" pilot 1
done
node "$S/lock.mjs" "$B"
collect/bin/python "$S/campaign.py" quality mixed closed cli >"$B/campaign.log"
for e in R Q0 Q1; do collect/bin/python "$S/measure.py" "$e" cli 10; done
collect/bin/python "$S/measure.py" new-off test 10 >"$B/vector-off.log"
node "$S/statistics.mjs"
for m in basic local; do
  node "$S/context.mjs" "$m" "$A/OrcaPod-Search" "$B" >"$B/context-$m.log"
  node "$S/deletion.mjs" "$m" >"$B/deletion-$m.jsonl"
  for p in Eco Balanced Performance Custom; do
    node "$S/cache.mjs" "$A/OrcaPod-Search" "$m" "$p" >"$B/cache/$m-$p.jsonl"
  done
done
collect/bin/python -B "$S/integrity.py" >"$B/public/integrity-3.json"
for suite in facts long rumba funes; do
  collect/bin/python "$S/external.py" new-basic "$suite" "$B/public/main"
done
for e in v15-basic Q0 R; do
  collect/bin/python "$S/external.py" "$e" long "$B/public"
  collect/bin/python "$S/external.py" "$e" rumba "$B/public/rumba-retry"
  if [ "$e" != R ]; then
    collect/bin/python "$S/external.py" "$e" funes "$B/public/main"
  else
    mkdir -p "$B/public/attempt5"
    collect/bin/python "$S/external.py" R funes "$B/public/attempt5" || echo 'ReMe funes indexing failed, check corpus limits'
  fi
  collect/bin/python "$S/external.py" "$e" facts "$B/public"
done
collect/bin/python -B "$S/public-summary.py"
collect/bin/python -B "$S/verify.py" >"$B/verified.json"
```

The public runs use fresh SQLite indexes or real in-process legacy ranking and external engines. They bypass the product publication path. The smaller OrcaPod-Search and co-change trials use the actual service and disposable test projects. The legacy interface runs a CLI per query. The service and external engines normally reuse a worker. The separate CLI series measures a new process per query, using an IPC bridge for the external engines. Query ranking uses up to ten unique IDs. Full packets, overview context and compressed previews are different measures.

Attempt 10 is the selected quality run. Mixed repetitions 10 through 14 alternate engine order. The supplementary vector-off ablation indexes documents in Local mode and forces the lexical query path. For a sensitivity check, copy the candidate scripts and test/bench-memory to the same relative paths in a frozen external tree. Repeat the three new test variants with attempt 20 and the new Basic and Local mixed runs with attempts 20 through 24. Rerun statistics.mjs to emit recheck.csv. Treat ranking changes on newly minted IDs as tie sensitivity and inspect per-query traces. Evidence for the primary runs lives in runs/*/rows.jsonl, process.json, optional python.jsonl and errors.txt. Inspect nonzero status, missing runs and model fallback before interpreting the aggregate CSV files. The process sampler uses Darwin physical footprint or USS and child resource usage. Fast exits may escape a sample.

## Optional loopback-only context agent pilot

Fetch the pinned QwenPaw source dependency subset during preparation, before accessing private repositories. No full QwenPaw daemon, host app or screen collection is required. The driver accepts the port of an already running test/agent-eval/local.py endpoint. Its only input is the two-turn synthetic Cedar example. Both engines have three calls of at most 256 generated tokens each. The transport maps text blocks and the completion limit to the local endpoint. It never interprets plain text as a successful tool action.

```sh
cd "$L"
base=https://raw.githubusercontent.com/agentscope-ai/QwenPaw/56acedc323245ca43dcce227db3c3b50938b3c89/src/qwenpaw
while read -r sha dst; do
  src="${dst#qp/}"
  if [ "$dst" = qpconfig.py ]; then src=agents/memory/reme_config.py; fi
  mkdir -p "$(dirname "$dst")"
  curl -fsSL --proto '=https' "$base/$src" -o "$dst"
done <"$S/cedar.sha"
shasum -a 256 -c "$S/cedar.sha"
RA/bin/python -B "$S/cedar.py" R 48673 >"$B/cedar/R-3.jsonl"
Q/bin/python -B "$S/cedar.py" Q 48673 >"$B/cedar/Q-3.jsonl"
```

## Optional private co-change experiment

Set `ORCA_EVAL_PROJECTS` to the absolute path of the [private project manifest](../agent-eval/real-projects/protocol.md#dataset).
Keep the four keys in the same order for rechecks. The file lists are unused here.

Use only with permission to read these four local repositories. The parent of the repositories is the sole argument. Darwin sandbox rules prohibit IP connections and IP binds for this process tree. Each trial has its own disposable profile. Only first-parent hashes, tree names and changed filenames are read. The driver computes code-path tokens in memory, sends no labels to participants and writes anonymized file IDs and commit hashes to the external results tree. Paths may still be guessable from hashes. Keep the results local.

```sh
cd "$L"
sandbox-exec -p '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(deny network-bind (local ip "*:*"))' collect/bin/python -B "$S/projects.py" "$C/.."
collect/bin/python -B "$S/project-summary.py" >"$R/projects/combined.json"
```

This task predicts files touched together in later commits. Its labels measure co-change, and provide no evidence that a code modification would pass tests. The recency baseline and all engines use the same frozen inventory. The evaluator discards the question's own file and retains up to nine other sources. New or uncovered target paths count as misses. Four projects provide only a weak basis for generalization.

## Optional VibeMemBench retrieval

Run only in the external lab after the inventory step. This additional public download is separate from all private projects. It selects the five closest smaller numeric suffixes per pilot task within the same repository and excludes every one of the 111 targets. Inspect the aggregate download log for errors before running the offline phase.

```sh
cd "$L"
collect/bin/python -B "$S/vibe-histories.py"
sandbox-exec -p '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(deny network-bind (local ip "*:*"))' collect/bin/python -B "$S/vibe-packets.py"
collect/bin/python -B "$S/vibe-audit.py" > "$R/vibe/history-audit.json"
```

The packet builder ignores PR and task instructions in older trajectories, all free text, model output content, test code and patches. It parses read command arguments as data without executing commands. A narrow identifier grammar yields earlier filenames and queried symbols. A heuristic stops collection at recognizable writes and cannot establish the exact time of every edit. The target question uses only identifier terms in the problem statement. Empty retrieval is preserved. Raw data and bounded packets stay inside the lab. Only hashes, aggregate counts and opaque keys leave it. Retrieval coverage alone is insufficient to score a solved task.

For a post-fix regression rerun use measure.py in a second frozen candidate tree. Rerun new-basic and new-local on test and closed using attempt 30 or 42. A pilot-only variant uses attempt 41. Recompute statistics.mjs and inspect regression.csv separately from the original held-out scores. To replay the private project inputs, run project-recheck.py with the repository parent and the candidate measure.py file under the same IP-denying sandbox as projects.py. Output under project indices 10 through 13 is excluded from the original estimates.

Two fresh imports on an identical candidate snapshot can be compared directly. Keep each experiment in its own folder and the original plan.json unchanged. Run from the same external lab directory with SNAPSHOT set to the absolute frozen checkout path.

```sh
sandbox-exec -p '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(deny network-bind (local ip "*:*"))' collect/bin/python -B "$S/project-recheck.py" "$C/.." "$SNAPSHOT/test/bench-memory/measure.py" 0 20 30 > "$R/projects/final.json"
for index in 20 30; do
  collect/bin/python -B "$S/project-summary.py" "$index" > "$R/projects/repeat-$index-combined.json"
done
```

Only the new engines are rerun in these two groups. Their timings include concurrent trial activity, so no paired CPU claim is made for post-fix checks.

## Supplemental synthetic answer diagnostic

Run from the same external lab directory after new-basic and new-local closed attempts 43, with the local synthetic endpoint running. Use measure.py with split closed and index 43 to produce that replay. These previously inspected histories are regression data. No independent claim can be based on this diagnostic.

```sh
cd "$L"
env -i HOME="$HOME" TMPDIR="$TMPDIR" XDG_CACHE_HOME="$XDG_CACHE_HOME" PATH="$PATH" LANG=en_US.UTF-8 node "$S/answers.mjs"
collect/bin/python -B "$S/answer-score.py"
```

The first process commits a plan before any model calls and alternates the two modes for each query. The only history provided is the longest ordered prefix of whole retrieved sources that fits in 1,024 UTF-8 bytes with local citation numbers. No source IDs, query IDs, group, task kind or gold labels enter the model prompt. Each completion is limited to 16 tokens, with one attempt per query. The second process runs only after all 600 outputs have been stored. It reconstructs prompt hashes and verifies the exact mapping from cited source numbers to the requested numeric settings. A lone zero indicates abstention. The evaluator separately reports correct responses against all known labels and appropriate abstention when the packet is missing evidence. The rubric requires an exact set of source-value pairs in any order. Units and free-form answers are outside this experiment.
