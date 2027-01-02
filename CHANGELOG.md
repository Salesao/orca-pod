# Changelog

## 1.6.1 - 2027-01-02

### Migrating projects with missing files

- [Migration](skills/orca-pod-memory-migrate/SKILL.md) lists missing historical
  file references in the preview and preserves the original tasks. Affected
  claims remain candidates with `SOURCE_MISSING` and `NEEDS_REVIEW`. Unsafe
  paths, unreadable sources and invalid records still block transfer.
- [Maintenance](skills/orca-pod-memory-maintenance/SKILL.md) can focus on
  those references with `missingSourcesOnly`. It checks the current tree
  and looks for rename candidates in local Git history. Check the evidence
  before accepting a new path. No link is rewritten automatically.
- Large imports can exceed 5,000 fragments in one transaction. Scans that
  only advance the maintenance cursor use the recovery log without making
  another copy of the entire Wiki. Existing SQLite projects need no upgrade.

## 1.6.0 - 2027-01-02

### Upgrading from 1.5 and earlier

- **Node.js 24 or newer is required.** Run `node "$POD/scripts/memory.mjs" probe`
  with `POD` pointing to the installed `orca-pod` skill. The probe checks the
  bundled SQLite build, FTS5 and restoration of a test database.
- Update the companion skills together. Stop older writers and back up your
  project memory. If `memory-query.mjs status` reports `migrationRequired: true`,
  existing indexed notes remain read-only, even when the index says `CURRENT`.
- Use [orca-pod-memory-migrate](skills/orca-pod-memory-migrate/SKILL.md) outside
  review. Preview the affected worktrees, sources and instruction changes
  before explicitly applying the transfer. After verification, the migrator
  removes the listed working originals. An interrupted transfer can resume.

### Project memory

- A local SQLite service stores versioned knowledge, evidence, decisions and
  task results. Worktrees share a project identity with separate scopes and
  settings. The Markdown Wiki lets you inspect knowledge and propose edits.
- Basic search stays offline and remains the default. Optional Local AI uses
  multilingual E5-small. Setup now controls context, resource and maintenance
  limits independently. Adaptive search keeps required evidence and disputes
  visible and prioritizes the requested symbol's file in Graphify navigation.
- Reviewers share a frozen snapshot. Changed sources and dependent claims
  are flagged when the review opens. A change to reviewed code invalidates
  the snapshot. Historical queries can still recover earlier decisions.
- [Manual maintenance](skills/orca-pod-memory-maintenance/SKILL.md) checks
  sources, conflicts, Wiki edits and retention. The [memory guide](skills/orca-pod-memory/README.md#storage-and-recovery)
  covers verified backups, recovery and deletion.

## 1.5.0 - 2026-12-30

### Local AI device selection

- In `orca-pod-setup`, choose **Project memory → Local AI → Compute device**.
  **Automatic** runs a short E5-small benchmark on first use and shares the
  recommendation across projects. **Basic** remains the default.
- For a manual choice, select CPU, a listed Windows GPU via DirectML or Apple
  Core ML on macOS. Setup rebuilds the project’s vectors when the device changes.
  Projects keep independent preferences and indexes and share one model.
- Existing 1.4 CPU indexes remain readable. The next setup or index sync
  resolves Automatic for those projects. Searches never run the benchmark.
- CPU and Core ML were exercised on macOS. Windows adapter selection has unit
  coverage. Inference on physical Windows GPUs remains unverified.

### Search quality

- The English and Russian forms compare the two modes on 120 OrcaPod-Search
  documents. For 100 questions with known answers, Basic found a relevant
  source in the top five 62 times and Local AI on CPU did so 95 times.
- For 20 more questions with no answer in the documents, Basic returned
  matches 11 times and Local AI 20 times. Check the cited lines.
  The [memory guide](https://github.com/Salesao/orca-pod/blob/v1.5.0/skills/orca-pod-memory/README.md#search-quality-in-the-form)
  explains how to reproduce the comparison using the original dataset.

## 1.4.0 - 2026-12-30

### Project memory

- **Basic** is the default and downloads no model. It replaces all-terms search
  with weighted BM25 over Markdown sections. Results include line citations,
  replacement history, evidence links, topic summaries and possible conflicts.
- **Local AI** combines Basic with multilingual E5-small (ONNX Q8) on CPU for
  paraphrases and cross-language search. Projects share one model and runtime
  under `~/.orca-pod/models-v1/` and keep separate indexes. No Ollama installation
  or API key is required.
- Choose a mode in the full English or Russian setup form. After saving and
  validating the configuration, setup installs E5-small if needed and updates
  the project index. The YAML-only editor leaves memory untouched.
- Use `status`, `links` and `topics` in the query CLI. Existing commands,
  source IDs and JSON result fields remain available. Ranking scores depend
  on the search mode.

### Upgrading from 1.3

- Use `orca-pod-memory-migrate` outside review to preview changes. Back up
  your project memory before applying the upgrade to Basic. The migration preserves
  notes and records and stops if the managed instructions contain manual edits
  or ambiguous markers. See the [memory guide](https://github.com/Salesao/orca-pod/blob/v1.4.0/skills/orca-pod-memory/README.md)
  for verification and rollback instructions.

## 1.3.0 - 2026-12-02

### Added

- Four standalone skills run in the current chat without an Orca profile or running Orca app.
  Install the role you need with its shared `orca-pod` files.
- `pod-planner` prepares a plan that another session can use. `pod-implementer` accepts
  an ordinary task, a plan or a review report. You choose when to hand work to another role.
- `pod-reviewer` checks current Git changes or a comparison you specify and returns a report
  with stable finding IDs. `pod-chief-reviewer` can verify fixes against those IDs and check
  the result against the task or plan. Both return the full report in chat when writing is unavailable.
- Standalone roles ask before adding optional skills or delegating work to available named helpers.
  The README includes selective installation, per-host invocation and a one-file calculator walkthrough.

## 1.2.0 - 2026-11-19

### Added

- A Coordinator can replace a failed role terminal within the same run. Each launch records the workspace,
  role, terminal handle and process incarnation. The replacement can resume from the previous review snapshot.
- The terminal reader retains up to 8 KiB of recent readable output for diagnosis after exit. It reads
  Qoder's rendered screen and accepts `--lines` as an alias for `--limit`.
- A user can authorize another bounded review cycle for specific open findings after `BLOCKED`.
  `EVIDENCE_GAP` identifies which TODOs need external evidence and which independent work can continue.

### Fixed

- Independent Pi helpers can start together on a new model route with the first parallel call.
  Pi checks helper availability before dispatch, explains admission failures, and reports the requested
  model and effort alongside values observed in the child session when available.
- Roles receive instructions to run independent assignments concurrently within their configured limit.
  Reports distinguish the total number of children launched from peak concurrency.
- `FINAL_READY` checks the Implementer's reply address before delivery. Review handoffs link each executed
  check to its exit status, saved output and snapshot. Roles can read new review reports while the memory
  index is frozen.

## 1.1.1 - 2026-11-18

### Fixed

- Pi roles now show the model the selected helper names and permitted `subagent` fields before the first call.
  A foreground call can launch a selected helper with just `agent`, `task` and `async: false`.
- If a call supplies a forbidden field such as `worktree` or `output`, Orca Pod blocks it before launch
  and names the field even when its value is `false`.

## 1.1.0 - 2026-11-17

### Added

- **Native Pi delegation.** Pi roles use the standard `subagent` tool for selected helpers, including
  background runs and bounded parallel workflows. A parent can continue independent work while children run,
  and must wait for all children before review or stage handoff.
- **Real Pi integration checks.** An isolated local model server exercises native delegation, independent parent
  work and concurrency limits with Pi 1.4.0 and `pi-subagents` 0.81.0 and 0.88.1.

### Changed

- The Pi role policy preserves selected models and thinking levels, child extension isolation, route preflight
  and the profile's concurrency limit. It refuses unverified workflows, incompatible routes and status that
  cannot be reconciled safely instead of silently relaxing those protections.
- Parent and child assignments share a working folder; non-overlapping write paths are agreed in the task and
  are not technically enforced. Tested native status snapshots limit one parallel workflow to 8 children and
  can stop delegation when a history of more than 20 runs is truncated.

## 1.0.1 - 2026-11-16

### Added

- **Quick configuration form.** The `orca-pod-form` skill reopens the existing browser form for an already
  configured project without repeating dependency setup, graphify, memory initialization or role launches.
  It is available in Pi, Claude Code, Codex, Qoder and OMP; model catalogs are discovered as before.
- **Safe form-only saving.** The quick form leaves configuration unchanged on cancel or timeout, validates all
  profiles before saving and checks for a changed file immediately before replacement. Older configurations
  requiring migration or profile reduction are directed to full setup instead of being changed on opening.

### Changed

- **Qoder terminal permissions.** Qoder terminal roles now always request
  `--dangerously-skip-permissions`, even when `full_access` is `false`. Other direct terminal launches still
  follow the profile's `full_access` setting. Qoder also offers its global `--reasoning-effort` levels:
  `none`, `low`, `medium`, `high`, `xhigh` and `max`.
- The targeted installer includes `orca-pod-form` and Qoder. The documentation includes a non-destructive
  OMP skill link, agent-specific invocations and a warning that regenerated YAML does not retain comments.
- Local `.qoder/` and `.playwright-cli/` folders are ignored by Git.

## 1.0.0 - 2026-11-16

### Added

- **Project memory skill.** `orca-pod-memory` keeps durable knowledge in `.orca-pod/memory`: current work in
  `activeContext.md`, durable pages, chronology, accepted ADRs in `deltas/` and immutable task results in
  `records/`. A derived lexical index answers `memory-query search`, `show`, `recent` and `context` without an
  extra model; a stale index stays searchable with a warning instead of passing for current content.
- **Graph map and project instructions in setup.** Setup checks `graphify-out/graph.json` or builds the initial
  structural map, then initializes the memory templates, runs structural lint and an index-only sync, and keeps
  one marked block in the project's `AGENTS.md` without overwriting user edits.

### Changed

- **Memory in the pipeline.** Each first handoff carries `MEMORY:` paths and the sibling memory skill. Only the
  Implementer writes memory, and memory, index and graph maintenance stop while a review is active; the final
  record follows the final verdict. A missing memory or graph stops preparation instead of being initialized
  silently.
- `memory-sync.mjs` saves one prepared record, updates the index and runs `graphify update .` once, reporting
  record, index, graph and overall results separately.
- Setup gained two ordered steps with their results in its summary, and the combined install command now
  includes `orca-pod-memory`.

## 0.9.9 - 2026-11-13

### Added

- **Chat and terminal role surfaces.** Setup selects a profile default and per-role overrides, allowing mixed
  workflows. Existing configurations continue to use terminals.
- **Surface-aware handoffs.** Roles use Orca's issued chat mailbox or terminal handle, preserve multiline
  payloads literally, and retain delivery receipts and replay identifiers without resending on silence.

### Changed

- Chat roles launch with the requested provider, model and effort; unsupported launches and terminal fallbacks
  are reported instead of silently replacing the requested surface. Chat Planners save and approve documents
  without the terminal-only Codex Plan mode and Stop hook.
- Chat permissions follow Orca's settings and helper policy is instruction-only: the current launch CLI does
  not configure these per chat. Pi chat launch with explicit model selection is refused by the tested Orca
  version; use a Pi terminal when a specific model is required.

### Fixed

- The catalog discovery regression test tolerates slower process startup under parallel test load while still
  verifying that an unresponsive provider times out.

## 0.9.8 - 2026-11-11

### Added

- **Qoder and OMP role providers.** Setup discovers their model catalogs and supported reasoning levels; the
  launcher registers selected native helpers and applies session permissions and delegation policy.
- **Custom helper roles in the setup form.** Define a name, one-line description, multiline instructions, model
  and thinking. Definitions are saved in the project YAML and registered for the launched session.
- **Required Pi question package.** The combined installation command and setup install `npm:pi-task` when
  absent. Existing npm, pinned, Git and local installations are preserved; failed installations are reported.
  Pi roles check the dependency before launch. The independent package provides `pi_task`.

### Changed

- **Five profiles and unlimited custom helpers.** Each role can select up to three preset specializations and
  any number of custom helpers. Concurrency remains independent: 6 by default, range 1–100. Profile migration
  keeps the active profile and four others, with a complete backup of the original settings.
- **Pi helpers preserve registered model providers without ambient diagnostics.** One child checks a new
  provider/model route before parallel dispatch; incompatible routes fall back to inline work.
- **Targeted checks and one cumulative final pass.** Fix verification covers the delta and affected consumers;
  Chief checks its own late fixes. Required checks that remain unavailable after bounded retry and fallback
  yield `COMPLETED_UNVERIFIED` when work is complete and blocking findings are resolved.
- **Grounded plan blitz and real Codex Plan mode.** Questions use recorded decisions and approved documents.
  Codex Planner enters verified Plan mode before task delivery; document saves verify the return to Plan.
- **Explicit session policy.** Coordinator launches request supported YOLO permissions. Direct launches use
  `full_access`; disabled delegation uses the strongest supported session controls and reports limitations.
- README and setup guidance in English and Russian now cover the expanded workflow and Pi dependency install.

## 0.2.1 - 2026-10-21

### Fixed

- **The Implementer no longer reviews its own code when there are reviewers.** In the `full`, `reviewer` and
  `chief` modes it could audit a finished stage with `verifier` subagents before the review request, which
  duplicated the review and delayed it. Now it runs only the plan's checks and sends one review request; the
  `verifier` self-check is only for the `self` mode, and a Codex Implementer gets `orca_verifier` only in that mode.

## 0.2.0 - 2026-10-19

### Fixed

- **`orca-pod-setup` with Pi before 0.74.** The Pi extension failed to load with
  `Cannot find module '@earendil-works/pi-ai'`: Pi 0.73 and older name their packages `@mariozechner/*`. The
  extension now loads each Pi package by either name, the question window works without `ctx.mode`, and the model
  catalogs read the old Pi too (its model list on stderr, the RPC without `--no-mcp`, the built-in Anthropic
  catalog without `ModelRuntime`).
- **Model catalogs when an agent's CLI is not on `PATH`.** The setup form and the launcher also look in the usual
  install folders (`~/.local/bin`, `~/.claude/local`, the running `node`'s folder, nvm, Volta, Bun, pnpm,
  Homebrew) and run the CLI by its absolute path; `ORCA_POD_BIN_DIRS` replaces that list.
- **Clear reasons in the `CATALOG` lines.** A crashed Pi reported only `Node.js v24…`; the line now names the error,
  and a sandbox refusal says to run the form with elevated permissions. A refused local port says the same.
- **Codex runs the setup scripts with elevated permissions from the first call** instead of failing in the sandbox
  first.

### Changed

- **Git is optional for the project.** Without a Git repository the config and the reports live in the project
  folder (the current folder, or its nearest parent with `.orca-pod/`), setup skips the `.gitignore` step, and the
  review reads the changed files from the Implementer's list instead of a diff. Git is still needed by the
  installer and by test mode.
- **The spec and the plan are easy to find.** The Planner prints `SPEC WRITTEN:` and `PLAN WRITTEN:` with the
  absolute path. `plan-blitz` opens with the document's path, shows it again at the approval, keeps a blitz log at
  the end of the document, says so in one line when there are no forks, and checks everything a plan adds to the
  spec before deciding there are no deviations.

## 0.1.0 - 2026-10-18

First public release: agent skills for [Orca](https://www.onorca.dev) that run one coding task through a team of AI
agents. They work with Claude Code, Codex and Pi.

### Added

- **`orca-pod`** runs a task through Planner, Implementer, and optional Reviewer and Chief Reviewer roles, each in its
  own Orca terminal with its own agent, model and thinking level. Independent steps run in parallel through helper
  subagents. The run ends with `FINAL_APPROVED`, `SELF_VERIFIED` or `BLOCKED`. A built-in test mode runs the whole flow
  on a demo task in a sandbox.
- **`orca-pod-setup`** writes the project's `.orca-pod/orca-pod.yaml` (profiles, roles, subagents) through a browser
  form in English or Russian.
- **`plan-blitz`** walks you through a spec or a plan before you approve it, with multiple-choice questions only where
  there is a real choice.
- README in English and Russian, with a logo, a pipeline diagram and a banner for each skill.
- Tests for the skills, the READMEs (including English and Russian parity) and the repository language rule.
