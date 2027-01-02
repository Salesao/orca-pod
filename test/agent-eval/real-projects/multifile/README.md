# Linked application changes

Run only on private, offline copies. The historical line experiment and this
one use different tasks. The parent protocol describes the local toolchain.
A scenario here supplies the paths, signatures, imports and insertion points.
The model must implement the function bodies. The checks exercise at least
two changed production files together. Keep the application-specific scenarios,
test adapters, source and logs in the separate private study directory.

## Inputs

Use a fresh STUDY with `before` and the existing parent manifest format. Each
manifest ID names a directory under `inputs/main`. Copy approved regular Git
blobs into its `src`. Verify the pinned revision and checksum before generation.
In `input.json` provide a query, `work: "related"`, two or more `files`, the
first path as `path`, source-derived `outlines` and ordered `slots`. Each slot
specifies the file `index`, exact function `signature`, behavioral `contract`,
unique parent markers `start` and `end` (both null for append), `indent`,
optional import prefix `pre` and an optional `wiring` pair for a caller. Use
empty strings for unused prefix, indent or wiring. Freeze acceptance tests
and record their hashes separately before generation.

## Stages

1. Run `node test/agent-eval/real-projects/retrieve.mjs STUDY LAB main linked` from the product root
   using the actual script path. Lookup terms come from the specified source
   filenames. Use the same three-card maximum and 2400-byte text cap across
   variants. Withheld evidence or overflow stops the run. The two current
   stores use a review cut covering all named files. The no-memory control
   receives the same declarations, signatures and contracts.
2. Run `generate.py STUDY WEIGHTS draft` through the throttled driver. Deny
   the model access to tests, solution copies and runner scripts. Run
   `assemble.py STUDY draft` with a trusted manifest. A response must provide
   one complete function. The conservative text check can reject valid code
   containing braces inside strings. It is not a security boundary.
3. Inspect the proposed code before any execution. Use an isolated native
   test runner with no credentials, external network or writes to original
   projects. Check the original failure first. Run focused tests in series.
   For each arm, place `{passed,summary}` and the log digest under
   `linked/main/checks/draft/ID-ARM.json`. Record malformed proposals as
   rejected. Do not invent test runs. Use a short diagnostic only.
4. Repeat generation and assembly with `repair` on draft failures. Keep
   every attempt. Use the original green result or the repair result under
   `checks/final` and run `generate.py STUDY WEIGHTS chief`. Chief's opinion
   cannot override a failing check. Count the draft, retry and final verdict
   tokens, including stops. Report total cost even for failures. Cost per
   success is undefined when no task passes.
5. Keep independent integration fixes and mutation controls separate. Require
   the clean patch to pass, then introduce one behavioral error at a time in
   each production file. Read the assertion failures. A build or runner error
   is insufficient evidence of behavior.

Each generation file holds the role, prompt hash, output, input count, output
count and standalone memory count. The latter is already included in input.
A planner identifies a boundary for review. The implementer receives one
function per call. The reviewer evaluates the combined code. The chief sees
the review and the final check result. This measures a constrained local
coding workflow with supplied tests, not autonomous repository exploration
or the cost of the supervising agent.
