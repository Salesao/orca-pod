# Cost of a resolved edit

This is an isolated macOS benchmark. It never uses the working repository as
the target of memory commands. The harness requires an existing isolated lab
with the archived v1.5.0 checkout, the frozen ReMe workers, MLX weights, E5
weights, a Node build with SQLite, and the collection environment with psutil.
Use a new empty run directory outside all indexed repositories.

```sh
R=$(cd ../OrcaPod-Memory-Results && pwd)
L="$R/lab"
D="$PWD/test/agent-eval/ownership"
W=$(mktemp -d "$R/ownership-repeat.XXXXXX")
PY="$L/bench/collect/bin/python"
export HOME="$L/home" HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
"$PY" -B "$D/cases.py" "$W/inputs" 26350419 > "$W/fixtures.sha"
node "$D/judge.mjs" "$W" pilot
node "$D/judge.mjs" "$W" main
"$PY" -B "$D/run.py" "$L" "$W" pilot pilot
node "$D/judge.mjs" "$W" pilot pilot > "$W/pilot-verdicts.jsonl"
"$PY" -B "$D/run.py" "$L" "$W" main main
"$PY" -B "$D/score.py" "$W"
(cd "$W" && shasum -a 256 -c SHA256SUMS)
```

Each of the ten configurations starts from a fresh profile for every series.
The archived engines publish one policy per ADR. The current service either
publishes the same text or imports the ADRs via the migration command. The
external adapters index the same documents. Each participant reads its top
three texts or fewer if the 1,024-byte limit would be exceeded. The code
control has no access to the policies. File creation and histories are
separate from the evaluator. Only public task inputs are sent to the driver.
Only approved return expressions can be installed. The judge rejects any
modified fixture bytes before it runs a single expression. It verifies
the hash of every edited file. Success requires all regressions to be fixed
and all previously passing cases to keep passing.

Four distinct local model calls perform planning, implementation, independent
review and adjudication. An extra revision call is charged on disagreement
or an invalid proposal. Queries in a batch are independent and run before
the batch log is published. There are ten logs and ten Light operations on
the current service. External update and legacy sync use the available native
operations. No extra language model operates in memory ingestion. Trials
retain every invalid response and every failed edit. The judge is separate.

The workload is a synthetic constrained edit test. Its ten policies form ten
clusters in one project. Three runs measure repeatability. They do not form
three independent user populations. The paired intervals resample complete
policies with all repetitions and are descriptive for this workload only.
A crossing in paired.csv requires no fewer successes and lower total tokens
per success through all later observed checkpoints. No crossing or no
defined comparison is recorded as a blank cell.

A short sampling interval approximates cumulative process-tree CPU through
intermediate checkpoints. Full-run CPU uses the waited child accounting.
The separate sample aggregate is never added to it. The sampler uses the
Darwin timebase and process footprint. Unified GPU memory is reported
separately by MLX and is never added again to the host peak. I/O counters
can miss short processes. Disk means managed storage for Orca and the
adapter-reported index for the external systems. Shared weights, installation
and channel-specific fees outside the local provider are excluded.
