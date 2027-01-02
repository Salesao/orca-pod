# Historical one-line edit evaluation

This is an opt-in macOS diagnostic. Keep the study outside every checkout in an empty private folder. The generator and measured controls require the same local tools and assets as the offline ownership study. No application is built or executed. The solver receives real local source code. Never publish its private inputs, raw answers, packets, patch files or traces. Do not send them to a remote model.

## Dataset

Set `ORCA_EVAL_PROJECTS` to an absolute path to a private JSON file outside Git.
Use four distinct repository directory names under `SIBLINGS` as keys. Keep the
same selection throughout a run. The history and co-change studies use only
the keys. The separate `project-service.mjs` check reads only the explicitly
listed UI files from HEAD. It requires at least two approved paths per project.

```json
{
  "web-one": ["src/ui/Badge.tsx", "src/ui/Button.tsx"],
  "app-one": ["lib/ui/badge.dart", "lib/ui/button.dart"],
  "app-two": ["lib/ui/icon.dart", "lib/ui/label.dart"],
  "web-two": ["src/ui/Label.tsx", "src/ui/Icon.tsx"]
}
```

`history.py STUDY SIBLINGS` reads Git objects from the four selected projects. It walks first-parent diffs, keeps bounded eligible replacements and writes the answer key under `sealed`. `prepare.py STUDY SIBLINGS` creates a shuffled 25 tasks per project in main. Only remaining items are eligible for prompt development in pilot. Each ticket contains the original location, a requirement derived from the edit and up to five parent files. The requirement can name the desired setting or identifier. These are small edit and navigation tests, not whole commits. Outlines come from the parent revision. Do not pass the judge key, later commit or destination to inference.

## Execution

Run from the product root. Give the lab its own HOME, USERPROFILE and TMPDIR. Disable Git hooks, lazy fetch and optional locks. Limit OpenBLAS, OMP, Accelerate, Rayon and Graphify to one worker. Block IP connections with sandbox-exec, allowing local Unix-domain sockets. Run only one command at a time at background priority. Use a new study directory for a new protocol. Resumption trusts existing outputs within the same frozen study. Store the implementation and input digests before main. Use `pilot` first, then `main` as SPLIT.

```sh
A=test/agent-eval/real-projects
python3 -B "$A/history.py" "$STUDY" "$SIBLINGS"
python3 -B "$A/prepare.py" "$STUDY" "$SIBLINGS"
node "$A/retrieve.mjs" "$STUDY" "$LAB" "$SPLIT" check
python3 -B "$A/gentle.py" "$STUDY/duty-$SPLIT.json" "$LAB/inference/bin/python" -B "$A/solve.py" "$STUDY" "$LAB/inference/model" "$SPLIT" check
"$LAB/graphify/bin/python" -B "$A/judge.py" "$STUDY" "$DART" "$PACKAGES" "$SPLIT" check
```

LAB must contain `source` at v1.5.0, an isolated `home/.orca-pod/models-v1` with G_E5 and runtime, Graphify with tree-sitter-typescript and the offline MLX-LM environment. Place an exact copy of the preceding implementation in `STUDY/before`. PACKAGES is a local Dart package configuration with package:analyzer. The driver starts a fresh service in each scratch Git copy, closes it before continuing and restricts Graphify to one worker. It never uses a sibling project's workspace, executable hooks or memory.

The four memory variants pass up to three indivisible notes with a common 1024-byte cap. A controller checks the envelope, source versions, graph state and withholding. The LLM consumes selected source text only. Local AI is the CPU E5 retriever. The common local coder is a separate model. Planner chooses a file among real candidates. On a miss, the controller uses the original location. Implementer and Reviewer independently propose a line. If neither satisfies the basic edit shape, a single retry is charged. Chief selects a proposal. All model input and generation tokens, including stops, are charged even for failed attempts. No model is used for parsing, writing or scoring.

For the open follow-up use `anchor.mjs STUDY LAB SPLIT` after check. Run solve and judge with stage `anchor`. This evaluates one new arm on the same inputs against frozen control answers. The locator receives the symbol and original line, without the target path. It operates on isolated in-memory stores with one shared E5 worker. Subsequent roles already know the file location and receive only obligations for a mechanical edit. Interpret this as a regression check on known tasks.

## Scoring

The judge checks unchanged surrounding lines, full file syntax and exact replacement text after removing outer whitespace. It records both source selection and successful edits. Cost is total tokens divided by accepted edits. Report errors, individual losses, gains and the control without memory. The paired intervals enumerate all ordered resamples of the four project clusters. No claim about application behavior, unrelated repositories or entire provider sessions follows from these checks.

## Supplemental file holdout

After check, run `python3 -B "$A/confirm.py" "$STUDY" "$SIBLINGS"` before inference. This excludes every prior target file and every prior replacement pair, gives priority to unseen commits and also considers non-merge branch history. It selects up to ten different target files per project. Commit overlap, shared dependencies and use of the same four repositories constrain generalization. Use `$STUDY/fresh` instead of STUDY for the remaining commands and pass `main confirm` to retrieve, solve and judge. The fresh arm runs actual service clients with frozen review IDs. The other three controls are no memory, v1.5.0 and the previous version. Use the same token cap, model, prompts, judge and quality thresholds. Report this series separately.

## Open regression and linked changes

For an open rerun, copy the frozen input tree and manifest to a private study, and copy the original `confirm/main/packets` to `strict/main/packets`. Run the solver with `main strict`. Only explicit identifier and quoted literal tickets get the exact token instruction. Run `preview.py STUDY main` with the same isolation. It keeps every model call, marks each fallback and uses the product preview only on rejected explicit edits. Score `strict` and `preview` separately with the post-run judge and its copy of `sealed`. Check individual gains and losses against the original answers too. This is a known sample.

The [linked exercise](multifile/README.md) has its own scenarios, checks, packet cap and completion criterion. Never pool its results with historical line edits.
