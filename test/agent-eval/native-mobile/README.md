# Mobile widget evaluation

This experiment uses six synthetic two-file edits and real Flutter widgets and React Native components. It is separate from the numeric policy trial in the parent directory. Each project has one task and four dated notes. The mobile connection, form state, response and layout flags are inputs to a real button or to its asynchronous event handler. Failure and recovery use local fake providers. No device, personal data or live app API is involved.

## Protocol

* Freeze inputs, hand-authored truth tables, output grammar, model settings and the order seeded with 737013 before generation. The solver receives the issue, initial sources and optionally raw graph facts and retrieved history. It cannot inspect tests, expected values, identifiers from evaluation or future files.
* Build one structural graph per baseline with Graphify 0.9.139 and network access disabled. Run each of seven engines separately through the benchmark adapter with a fresh project and home. Use three unique documents in their original returned order and 1,024 bytes each for the history and graph budgets. History may be useful, noisy or irrelevant. The two code-only controls receive no history.
* Compare 16 arms per project in shuffled order. Run one pilot, then three stateless generations in each arm. No training, repairs, best-of selection, cache of model answers or tool calls. Keep identical prompts across rounds.
* Only two Boolean expressions are editable. A parser accepts declared identifiers, negation, conjunction, disjunction and parentheses. The runner regenerates source from the parsed forms. Invalid replies leave both files unchanged and count as failures.
* For every arm, compile independent modules under a fresh directory. One runner per framework batches separate tests. Flutter tests tap a Material button. The RN Jest preset and React Test Renderer exercise a Pressable and inspect state. The tests run on the host without an emulator or device build.
* Require all changed guard tests, all changed response tests and all preserved behavior tests. There are eight input triples and eight response triples per feature, split into changed and preserved groups. The latter also tests double submission, a pending lock, a failed callback, an error message and a successful retry. A group can stop on the first failure. Four calibration variants for each project must exhibit the expected failures for unchanged and partially repaired code. Test runner exit 1 is expected for mixed batches. Missing trials and incomplete runner output stop scoring.
* Pair attempts by task, round and graph status for Rescue and Harm. Use 10,000 bootstrap resamples of the six projects. Repetitions of a deterministic model are not independent projects. Compute the cost of success using all generation tokens, including failures. Model timings include loopback queueing. Horizons 1, 10 and 18 take prefixes of measured repetitions. A horizon of 100 cycles the 18 attempts and is only a projection. Measure graph and retrieval separately once per project, without charging them repeatedly for replay.

## Recompute from the retained evidence

Run from the repository root on the original Mac lab with its frozen Python, Node 24, Graphify, Flutter and benchmark adapters. No generation server is needed to audit retained files.

```sh
R=$(cd ../OrcaPod-Memory-Results && pwd)
D=test/agent-eval/native-mobile
N=$R/native-mobile
export HOME=$N/lab/home PYTHONDONTWRITEBYTECODE=1
export PATH="$N/lab/flutter/bin:$R/lab/graphify/bin:$PATH"
"$R/lab/bench/collect/bin/python" "$D/summarize.py" "$R" | cmp - "$N/summary.json"
```

The audit reconstructs prompts from baseline files and source rankings, checks the digests of the locked files, re-parses every reply, compares regenerated and executed modules, and reads actual test runner outputs. It also checks Basic and E5 traces. The report lists each gain and loss by attempt, each retained result by project and each pair of systems. Use normal Python without optimization so assertions run.

## Re-run component tests or start a new series

Use a fresh shell with the public Flutter SDK at revision 9584c6713b324636289d067944a46fd6b49df14b in PATH or set FLUTTER_SDK. The script creates an isolated directory under the lab scratch area, checks out a separate Flutter SDK, copies the SDK tool cache and uses the frozen dependency locks. Installation may access public package registries. Allow several GiB for each run. The read-only prerequisites are the original lab, adapters, local E5 files, package locks, model metadata and v1.5 source export. Run from the repository root.

```sh
R=$(cd ../OrcaPod-Memory-Results && pwd)
D=test/agent-eval/native-mobile
sh "$D/reproduce.sh" "$R" replay
```

Replay compiles and tests all retained edits and checks equality against the original scores. For new generations only, ensure a single local inference server is listening on 127.0.0.1 port 48673. If absent, run the following command in another terminal. Keep the shared server running for the duration of all clients.

```sh
R=$(cd ../OrcaPod-Memory-Results && pwd)
HOME="$R/lab/home" "$R/lab/inference/bin/python" test/agent-eval/local.py "$R/lab/inference/model"
```

With the same lab variables, run `sh "$D/reproduce.sh" "$R" fresh` to rebuild graphs and indexes, make 384 new local requests and run the component tests. Never use a working memory directory as the experiment root.
