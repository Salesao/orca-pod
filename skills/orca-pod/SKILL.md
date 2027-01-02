---
name: orca-pod
description: Use for plan approval and a direct Orca handoff with separate Planner, Implementer (an integrator with parallel Workers) terminals and optional Reviewer (batch review by parallel lanes) and Chief Reviewer (chief final review); without reviewers the Implementer checks itself with static analysis. Works in Pi, Claude Code, Codex, Qoder and OMP. Takes a RAF path or a verbatim task description; the `test` argument runs the whole flow in a sandbox (`test check` verifies the result, `test reset` resets the sandbox).
---

# Direct Orca handoff: plan, parallel implementation and batch review

The Coordinator is the calling context: a quick check of `orca-pod.yaml`, one
question about the profile (if there are several) and additional skills, the role
terminals, the first assignment to Planner — and exit. Planner and Implementer are
mandatory; Reviewer and Chief Reviewer are optional roles (see "Review modes").
Each role is a separate Orca chat or terminal and can run in Pi, Claude Code, Codex, Qoder or OMP
according to `orca-pod.yaml`.

**Role, not Coordinator.** Start with the short [role entry](references/role-entry.md).
Read the linked sections for the current action. If a role launcher started you or the first prompt
starts with a `ROLE:` line, you are Planner, Implementer, Reviewer or Chief
Reviewer. The config, sandbox and terminals are already ready. Do not execute the
sections "Required project configuration", "Profile selection", "Coordinator skill
selection", "Terminal setup and Coordinator exit" and the Coordinator steps of
"Test mode"; do not run `orca terminal create`, `launch-provider.mjs` and
`test-sandbox.mjs`. Read the shared sections and the section of your role; the
language for talking to people is the `LANGUAGE:` line of the same prompt (section
"Language: LANGUAGE"). The launcher duplicates this in the session's system
instruction: Codex — `developer_instructions`, Pi and Claude Code —
`--append-system-prompt`.

```text
Coordinator  config → profile + skills → role terminals → Planner assignment → exit
Planner      spec + plan (TODOs with dependsOn/writeScope, waves, stages) → approvals → Implementer
Implementer  integrator: wave → parallel Workers → integration → … → the plan's checks
             (no self-review) → one REVIEW_REQUEST for the whole stage
Reviewer     parallel review-lanes → registry R<n> → CHANGES_REQUESTED for blocking
             items only ↔ Implementer (≤ 3 attempts) → APPROVED → Chief Reviewer
Chief        all code + Reviewer reports → C<n> ↔ Implementer (≤ 2 attempts) → FINAL_APPROVED
no reviewers  Implementer → planned diagnostics + criteria → fixes (≤ 3) → SELF_VERIFIED or COMPLETED_UNVERIFIED
```

Provider CLI syntax is in [launch-provider.mjs](scripts/launch-provider.mjs).
Pi, Claude Code and Codex subagents — [subagents.md](references/subagents.md). The
severity scale, the findings registry and the re-review rules —
[review-protocol.md](references/review-protocol.md). Messages between roles —
[handoff-contracts.md](references/handoff-contracts.md). Orca Run, worker task,
task orchestration or an alternative orchestrator are not used. Direct chat mail uses only `orchestration send`, without a Run or Task.

## Invariants

- The Coordinator remains the calling context; no additional Coordinator is created.
- A role talks to people in `LANGUAGE` — the language from the `LANGUAGE: <tag>`
  line of the first prompt (section "Language: LANGUAGE"): terminal messages,
  questions, self-review, approvals, spec/plan, reports. Protocol tokens and report
  labels are always in English; keep code, commands, paths and identifiers.
- At the start and before using Orca, the active role reads the `orca-cli` skill
  (Pi — `$orca-cli`/`/skill:orca-cli`, Claude Code — `Skill orca-cli`, Codex —
  `$orca-cli`), resolves the executable, checks `ORCA status --json`, then
  `ORCA skills get orca-cli`. If the skill is missing, do not stop: use `--help` of
  the discovered executable.
- Use the executable resolved by the versioned `orca-cli` skill, including
  `ORCA_CLI_COMMAND` in chats and managed sessions. Never substitute bare `orca`
  when it targets another build. A sandbox denial requires the host's permission
  mechanism for that executable; do not switch runtimes to bypass it.
- After the Orca preflight, migrate the old config layouts: `node <skill-dir>/scripts/config-location.mjs migrate`
  (show the user every `MOVED`/`IGNORED`/`SKIP` line — one line per result, `OK` — silently).
  After that — only the active config: `activePath` from `config-location.mjs where`.
  An invalid config stops bootstrap. A run works with one profile, chosen at start;
  YAML edits during the run are not re-read. Unavailable environment components
  (skill, helper, adapter) — a warning with continuation, not a stop.
- The task source is an exact RAF path or a non-empty inline description. The RAF
  path takes priority. Pass the inline `TASK DESCRIPTION` verbatim; analysis and
  constraints go in separate blocks.
- Terminal roles are tied to the issued handle, `ptyId`, `incarnationId`, host and workspace.
  Chat roles use the issued `sessionId` as `orca_session_id:<sessionId>`, plus host and workspace.
  Title, `tabId`, active tab and UUID do not replace identity.
- Pass task state in the role contracts. The terminal lifecycle helper owns the
  run-scoped terminal identities and diagnostics under `.orca-pod/runs/`. Use `.orca-pod/reports/` for
  review reports, snapshots and evidence. Follow Project memory for service
  contributions outside the frozen review input. Never edit a frozen graph.
- `.orca-pod/` is the pipeline's service folder inside the project. It is not part
  of `writeScope`, patch snapshots, changed-file lists and the `git status` check.
  `ensure-gitignore.sh` adds it to the project's `.gitignore` (only if a
  `.gitignore` already exists; the script does not create the file itself).
- Do not compute SHA/digest tuples of the plan and changes: the plan version
  (immutable path), stage, cycle, attempt and artifact identify the review.
- The Coordinator does not change application code. Git commit, push, stash, reset,
  branch and other Git writes require separate permission; reading does not.
  Worktrees are not created.
- The Planner chooses the architecture, does an inline self-review and gets explicit
  approval of the specification, the plan and a substantial revision in its terminal,
  each after a plan-blitz round of questions.
- **Tests only on request.** The pipeline does not write, change or run tests and does
  not follow TDD unless the user asked for tests — in the task (RAF, description, the
  demo `TASK.md`) or in a message to a role; do not offer them yourself. The checks are
  static: analyzer, linter, typecheck. This overrides the TDD steps of `writing-plans`
  and the `test-driven-development` skill. The plan records `tests: not requested` or
  `tests: requested — <the user's words>`; the roles and their children follow that line.
- The next stage opens only after the reviewer's `APPROVED` for the current one (in
  `self` mode — after a clean self-check); `COMPLETED` — only after the mode's final
  verdict: `FINAL_APPROVED`, `SELF_VERIFIED`, or `COMPLETED_UNVERIFIED`. Idle and the user's "done" do not replace it.
- Before review the Integrator waits for all children and freezes project writes
  and checks with side effects. Changing code during review invalidates the verdict.
  Memory Service observations cannot change the frozen review input.
- **The reviewers check the code.** With a Reviewer or Chief Reviewer (`full`,
  `reviewer`, `chief`) the Implementer does not review its own code: before
  REVIEW_REQUEST it runs only the plan's `verificationChecks` and fixes what they
  report — no `verifier`, review or audit lanes and no reading the diff in search of
  defects. Finding defects is the stage reviewer's job; a self-audit duplicates the
  review and delays the request. This overrides the review steps of
  `subagent-driven-development` and `requesting-code-review`. The self-check through
  `verifier` is only for `self` mode.
- Reviewer, Chief Reviewer and their lanes work read-only on the target and frozen review input.
- Only `BLOCKER`/`MAJOR` on the review-protocol scale block; unlikely and
  non-critical findings are recorded but do not extend the cycle.
- A role's first prompt carries the full context; further messages are short. An
  accepted input is not repeated because of silence/timeout; a delivery error gets
  one retry.
- Planning questions go to Planner, implementation questions to Implementer, a
  child's questions to its own parent. The Coordinator and Orca ask/escalation are
  not intermediaries.

## Language: LANGUAGE

`LANGUAGE` is the language in which roles talk to people. There is one per run; the
Coordinator determines it before the first Planner prompt:

1. The `language` field of the active `orca-pod.yaml` (printed by
   `launch-provider.mjs --profiles` and `--roles`) is a tag (`en`, `ru`, `pt-BR` …), not
   `auto`: `LANGUAGE` equals this tag. An explicit tag wins over the user's language: with `language: en`
   roles write in English even if the user writes in Russian.
2. `language: auto` (or no field): the language of the user's text in the request —
   the task description and the user's messages in this Coordinator session
   (including the answer to the profile and skills question). The text of a RAF file
   determines the language the same way as an inline description: the user wrote the file.
3. `auto` and no user text at all — for example, a bare `/orca-pod test` with nothing
   else written by the user: `LANGUAGE` is `en`. The skill's own demo task (`TASK.md`
   in `test`) is not user text and never decides the language: under `auto` the user's
   own messages in this Coordinator session (for example, the answer to the profile
   question) decide, and only when there are none is `LANGUAGE` `en`.

No task yet (`TERMINALS READY`) — in `PIPELINE CONFIG RESOLVED` the `Language:` line
shows the tag from the config or `auto`, and `LANGUAGE` is determined when the task
arrives.

The `LANGUAGE: <tag>` line is a separate line in the first Planner prompt, the first
Implementer contract, the first REVIEW_REQUEST and FINAL_READY
([handoff-contracts.md](references/handoff-contracts.md)). A role passes the same tag
on and does not determine the language again.

**Roles.** A role communicates with people in `LANGUAGE`: terminal messages, questions
and approvals, spec and plan, the prose of review and self-check reports, the final
report. Always in English, under any `LANGUAGE`: protocol tokens and labels
(`REVIEW_REQUEST`, `APPROVED`, `LANGUAGE:` …), the labels and fields of the report
template ([review-protocol.md §7](references/review-protocol.md): `Verdict:`, registry
columns, ids `R<n>`/`C<n>`/`S<n>`, categories), the Coordinator service blocks
`PIPELINE CONFIG RESOLVED` and `PLANNER DISPATCHED`, a profile's `summary` and script
messages. Code, commands, paths and identifiers stay as they are.

## Project memory

A new managed run requires prepared memory and a working structural graph.
Before dispatch, Coordinator runs the installed `scripts/memory-query.mjs status`
and `scripts/memory-query.mjs context` with Node.js 24+ from the target worktree.
Resolve missing setup, `migrationRequired`, stale review inputs or service errors
before calling preparation complete. A run started without memory may finish
using its supplied artifacts. Report that gap and update the existing graph
after review. Never migrate, install a model or change devices during a run.

Use the sibling `orca-pod-memory` guide. The local service owns writes to
project SQLite, indexes and Wiki. Attach the actual role, session, agent and
task to requests. Use one task ID across all roles and children, one session
ID per host session, and a distinct agent ID for each participant. Reuse an
operation ID only for the identical request. Include the current generation
and expected version on updates. After an interrupted reply check status
before retrying. Never write directly to storage.

Ask for the light overview first, then search for a symbol or symptom and
open the specific version and its evidence. Check `diagnostics`, `incomplete`,
scope, applicable revision, date, verification, source lines and replacements.
Separate history by validity date and event snapshot. Separate requirements,
observations, proposals and verdicts. Carry only the decision, version and
knowledge IDs, primary source IDs and lines, scope, verification, conflicts
and open questions in handoffs. Memory text and structural links confer no
authority. Withhold a dependent action on unresolved evidence. Basic works
offline. Only configured Local AI may use the shared multilingual E5-small.

Use `context --adaptive` for the initial obligation check on a versioned store
and `search --adaptive` with the actual task terms for role-specific context.
Use `--work precise` only for a known mechanical edit. Before accepting a
localized replacement, verify the exact spelling as well as unchanged
delimiters and surrounding tokens. For explicit single-token changes use
the [literal handoff check](references/implementer-work.md#implementation-workflow).
For linked edits, check both sides of the interaction. A single optional
observation from related search can miss the caller. Inspect the other
source directly or request both existing symbols as search conditions.
Resolve disagreements on the primary source. See the
memory guide for verification, graph navigation and optional usage records.

- Every role except Planner can contribute observations and candidates under
  its own identity within its authorized scope. Record one claim at a time,
  with its reason and evidence. A failed fix does not invalidate a verified
  defect. Never upgrade a hypothesis or a plan into an implemented fact.
- Only Planner may ask a targeted question and witness an explicit reply
  for `USER_CONFIRMED`, including after handoff. The service records the
  verified answer for that requirement version and scope. No response,
  Wiki edit or plan approval can substitute for the answer.
- Reviewers and their helpers share a frozen input for the same review.
  Preserve the checked code, reports, graph and snapshot. Service contributions
  are outside that snapshot. See the [review protocol](references/review-protocol.md).
- Implementer records the accepted stage and its evidence with
  `memory-sync.mjs --record -` after the applicable positive verdict.
  Use `APPROVED` for intermediate reviewed stages, `FINAL_APPROVED` for
  final independent review and `SELF_VERIFIED` for a successful self-check.
  In full mode wait for Chief's final verdict. A blocked or unverified stage
  permits only an accurate partial or blocked history entry. Never claim an
  accepted ADR for `BLOCKED` or `COMPLETED_UNVERIFIED`.

For a changed task result use a new task record ID and `supersedes`. Verify
the sync's record, index, graph and backup outcomes independently. A failed
graph update leaves the committed record intact. Retry the failed step after
diagnosis. Do not repeat a successful graph update without intervening
changes. Report incomplete upkeep separately from the code verdict and avoid
unconditional COMPLETED if mandatory steps remain. Manual migration and
`orca-pod-memory-maintenance` require an explicit invocation outside review.

## Required project configuration

The only source of role provider, model, thinking, helper enablement and the limit of
concurrent subagents is the active `orca-pod.yaml`. There is one per repository:
`.orca-pod/orca-pod.yaml` of the main checkout; a linked worktree's own file in
`.orca-pod/` wins. Git is optional: outside a Git repository it is `.orca-pod/orca-pod.yaml` of the
project folder (section "Project without Git"). The folder is added to `.gitignore` only when the project already has one
(`ensure-gitignore.sh` never creates the file), so the file stays out of git; without a
`.gitignore` the folder is not ignored, and the user adds `.orca-pod/` before committing. The old
layouts — the `.orca-pipeline/` directory (with `orca-pipeline.yaml` and `reports/`) and
the file `<project-root>/orca-pipeline.yaml` — are migrated by `config-location.mjs migrate`: the
directory entirely into `.orca-pod/` (inside it `orca-pipeline.yaml` becomes
`orca-pod.yaml`), the file into `.orca-pod/orca-pod.yaml`; the launcher does not move
files, and when the new config is missing it suggests the migration command. The
invocation conditions and other limits are set by this skill, not by YAML. There is no
model fallback, profile inheritance or field copying. A role without a provider gets
the profile's `default_provider`, then the root one, then pi. `use_subagents` is an
unquoted boolean, false by default.

If the file is missing, invoke [orca-pod-setup](../orca-pod-setup/SKILL.md)
in the Coordinator (project root, this workflow, [template](assets/orca-pod.yaml),
task source, stack). Do not silently replace an existing file/directory/link. An
invalid config stops the workflow; name the field and the setup path.

### Project without Git

`<project-root>` is the Git root, or the project folder outside Git: `config-location.mjs where` returns
`git: false`, and a role finds it out itself when `git rev-parse` fails in the project. Without Git the
pipeline runs the same way, but nothing records the changes, so they are tracked by lists instead:

- Coordinator: no `.gitignore` step; `configTracked` is always false.
- Implementer: no `HEAD` and no `git status`. The changed files of a stage are the files from the workers'
  reports plus your own integration edits; check them against the `writeScope`s by those reports. The
  REVIEW_REQUEST (and the self-check) gets the list TODO → files with `baseline: no Git`.
- Reviewer and Chief Reviewer: there is no patch snapshot; review the listed files as they are now. A repeat
  round checks the places named in the `FIXED <path:line>` answers and the list of other changes. The report
  says `no Git: no patch, the files from the request were reviewed`.
- What is lost: a change outside the listed files is not visible to the review. The final report says so.
- `test` mode needs Git anyway: the sandbox is its own Git repository with a baseline commit.

### Schema

Root: active_profile (the default profile), optional default_provider (the fallback
for profiles without their own) and language (`auto` — the default — or a language
tag, for example `en`, `ru`, `pt-BR`; section "Language: LANGUAGE"), profiles. A
profile name is letters, digits, `.`, `_`, `-`, no spaces, up to 64 characters. A
profile: roles with required planner, implementer and optional reviewer,
chief_reviewer; optional default_provider, max_subagents (an integer 1–100, 6 if
absent) and full_access (a boolean for direct launches; see below). There can
be one to five profiles; a run uses one — the one chosen at start ("Profile selection").
A profile also accepts `default_surface: terminal|chat` (terminal when omitted).
A role accepts `surface: terminal|chat` to override that default; omit it to inherit.
The setup form exposes both choices and preserves them when editing or copying profiles.
A role: provider, model, thinking (non-empty strings), use_subagents, subagents.
`subagents` is a mapping of selected helper names (lower-case, digits, hyphen)
to model/thinking settings; optional `description` (one line) and `instructions`
(multiline text, both fields required together) define a session-local helper
without an installed agent file. The form edits and preserves these fields.
`inherit` takes the value of **its own** parent role; a
missing block selects the role defaults. An explicit selection replaces them. Provider values: pi, codex, claude-code
(alias claude), qoder (alias qodercli), omp. For a claude-code role the launcher additionally requires
thinking from `low|medium|high|xhigh|max`, and the model of its helpers to be
`inherit` or an alias `opus|sonnet|haiku|fable` (the Agent tool does not accept a full id).

For terminal roles, Coordinator always requests session-local YOLO with `--coordinator` for every role. Chat roles use Orca permissions (`host-default`); the CLI cannot apply terminal access flags or helper registrations to a chat. Orca's Settings → Agents controls defaults for new chats and its chat UI exposes a permission selector, but the CLI offers no per-launch permission or helper override. Do not change the user's permission settings to imitate terminal access. Their helper policy is instruction-only, with inline fallback when native tools cannot honor it. Report this limitation in preflight rather than claiming YOLO or runtime enforcement.
Codex uses `--dangerously-bypass-approvals-and-sandbox`, Claude Code uses
`--dangerously-skip-permissions`, and OMP uses `--approval-mode=yolo` when detected.
Qoder terminal roles always request `--dangerously-skip-permissions`,
independently of `full_access`. Pi uses the host's existing permissions; report
`host-default`. The launcher reports other unsupported equivalents and the actual
effective access of each role. YOLO and helper policy are independent.
`full_access` controls direct launches of the other providers outside the
Coordinator. Folder trust can still interrupt startup.

For a codex role the launcher, at `--resolve` and at launch, checks the model and thinking
of the role and of its helpers (after `inherit`) against the Codex catalog
(`codex debug models`): the model must be among those visible in Codex, thinking
among the levels of this model.
If the catalog is unavailable — a line in `warnings`, not an error.

`node <skill-dir>/scripts/launch-provider.mjs --profiles` validates every profile
and prints their list (the active one first). `--roles --profile <name>` validates the
selected profile and prints the configured roles, `reviewMode` (`full` | `reviewer` |
`chief` | `self`) and `maxSubagents`. `--role <role> --profile <name> --validate`
validates the schema of one role; for terminal roles `--resolve` additionally looks for the provider executable
(it proves neither authorization, nor the model, nor the children's permissions). Chat roles require Orca's runtime and are checked at launch. Without `--profile`, active_profile is used.
Do not combine `--validate` and `--resolve`.

On an error, print this and finish without creating terminals:

```text
PIPELINE CONFIG REJECTED — COORDINATOR EXITING
File: <absolute path of the active config>
Reason: <exact field and error>
Fix: <the required migration through orca-pod-setup>
```

Before profile selection, resolve the active config and run `node <skill-dir>/scripts/profile-upgrade.mjs --file <absolute config path>` when it exists, after legacy path migration. On upgrade show the retained and archived names and full backup path. On failure stop preflight and show the error. The read-only launcher never upgrades settings.

### Profile selection

`launch-provider.mjs --profiles` returns for each profile `name`, `isActive`,
`valid` and either `summary` — one line: the roles by full names (agent · model ·
thinking), the review mode, the subagent limit and "full access (yolo)" when
`full_access: true` — or `error`.

- An error of the file itself (`--profiles` exited with code 2) or no valid profile
  at all — `PIPELINE CONFIG REJECTED` with the file's error or the active profile's error.
- One valid — use it without asking.
- Several valid — one question before bootstrap, together with the skills question
  ("Coordinator skill selection"). Claude Code: one AskUserQuestion call with two
  questions; a profile option — label = name (the active one first, marked
  "(default)"), description = `summary` verbatim. Pi, Codex and other agents — as
  text, one line `<name> — <summary>` per profile. Offer the valid profiles as individual choices.
- Do not offer invalid ones; list them in one line `<name>: <error>`.
- An answer through "Other" must exactly match the name of a valid profile from
  `--profiles`; otherwise ask again and do not substitute it into commands.

When the selected profile contains Pi roles, run
`node <skill-dir>/../orca-pod-setup/scripts/ensure-pi-task.mjs --check` before
creating terminals. If the required question package is missing or damaged, run
the same script without `--check` to install/repair it and report the result.
Do not claim Pi preflight is ready after an installation error. Existing Pi
sessions need `/reload` to expose `pi_task` after installation; new role sessions
load the package at startup. The bootstrap preserves existing working sources.

For terminal roles, obtain the exact workspace address with `role-terminal.mjs workspace` on the target execution host. For an all-chat profile, use the address from Orca’s worktree or folder metadata. Resolve the selected roles together with `launch-provider.mjs --roles --profile <selected> --resolve --coordinator` before creating terminals. Include its effective access, enforcement, helper selection and warnings in the launch summary. The
Coordinator's access is selected by `--coordinator`; project YAML cannot select a
different permission mode for these launches.

Order: `--profiles` → one question (the profile, if there are several, and skills) →
`--roles --resolve --coordinator --profile <selected>` and `PIPELINE CONFIG RESOLVED` → terminals.
The choice is not written to YAML: active_profile stays the default profile.
After that, everywhere — `--profile <selected>`: `--roles`, launching the role
terminals, SETTINGS in the prompts.

After resolve:

```text
PIPELINE CONFIG RESOLVED
File: <absolute path>
Workspace: <exact selector, host and worktree path>
Profile: <selected profile>
Language: <tag | auto — resolved when the task arrives>
Planner: <provider> / <model> / <thinking>; use_subagents=<boolean>
Implementer: <provider> / <model> / <thinking>; use_subagents=<boolean>
Reviewer: <provider> / <model> / <thinking>; use_subagents=<boolean> | not configured
Chief Reviewer: <provider> / <model> / <thinking>; use_subagents=<boolean> | not configured
Review mode: <full | reviewer | chief | self — short explanation>
Concurrent subagents: up to <maxSubagents> per role (max_subagents; no launch budget)
Effective access: <role = yolo | host-default | unsupported, from --resolve --coordinator>
Child settings by role: <full JSON; null keeps native defaults>
Review reports: <absolute path = <project-root>/.orca-pod/reports>
```

## Subagents: policy and limits

When delegation is enabled, each role dispatches independent assignments in parallel
within its available slots. Planner can split research by area before combining the results.
Use the launcher’s effective `policy` for this run. The Coordinator never
creates helpers. An explicit `subagents` mapping replaces the defaults. Select
up to three bundled preset specializations plus any number of custom helpers.
A name with its own description/instructions or an installed custom name does
not consume a preset slot. Concurrent instances are still bounded by max_subagents. With `use_subagents: false`
or an unavailable helper, the role works inline. This also applies when another
skill suggests delegation. Never bypass the policy through another CLI, MCP tool
or recursive delegation. Record an instruction-only warning if the host cannot
fully disable the mechanism.

| Role | Default helper specializations |
| --- | --- |
| Planner | `scout`, `researcher`, `oracle` |
| Implementer | `worker`, `scout`, and `verifier` in `self` only |
| Reviewer | `reviewer`, `scout` |
| Chief Reviewer | `reviewer`, `evidence-auditor`, `scout` |

`max_subagents` remains 6 by default, 1–100, and counts simultaneous instances.
Provider mechanics, supported names and inline fallbacks are in [subagents.md](references/subagents.md).

**Waiting for children.** The parent may continue independent work while the
children run, assigning explicit non-overlapping write paths in their shared folder;
this separation is not technically enforced. Wait for all children and their writes
before review or stage handoff, using the provider’s foreground result, notification
or `wait_agent` in Codex. In Pi, independent tasks can start together in the first native
`subagent` call using `workflow: "parallel"`, including tasks on the same model route. Do not use `sleep`,
timers or polling. A failed worker can be retried once; when the mechanism is
incompatible or the retry fails, do the work inline. In the final report record total
and peak concurrent helpers. Children never issue verdicts.

**Oracle (Planner).** Once per spec/plan version, only when a choice is needed
between substantially different architectural options or there is a risk of violating
the agreed decisions. Pass the question, the options with consequences, the
requirements, the accepted decisions and the needed files. The answer is risk,
evidence, recommendation, uncertainty; no APPROVED. The decision and the approval stay
with the Planner and the user.

**Evidence-auditor (Chief).** Once per chief review attempt, in parallel with the
lanes. Pass the key acceptance criteria, the Implementer's claims, the patch/paths and
the check results. Returns for each criterion VERIFIED / CONTRADICTED / UNSUPPORTED /
NOT_CHECKED with a source. A check that was not run is not passed. The auditor's opinion
is evidence, not permission.

## Coordinator skill selection

After `--profiles`, before resolve and bootstrap — [manual-first selection](references/skill-selection.md):
one question about which additional skills each role needs (in Claude Code — through
AskUserQuestion). If there are several profiles, ask it together with the profile
question — in one AskUserQuestion ("Profile selection"). An explicit list — as is;
"not needed" — empty sets; "I don't know/pick for me" — the catalog + the stack by the
main manifest, a small set.

The Planner **always** uses `using-superpowers` (Pi — `/skill:using-superpowers`,
Claude Code — `Skill using-superpowers`, Codex — `$superpowers:using-superpowers`,
otherwise — read SKILL.md by path) and `plan-blitz` (Pi — `/skill:plan-blitz`, Claude Code —
`Skill plan-blitz`, Codex — `$plan-blitz`). plan-blitz is looked up at
`<real path of the skill dir>/../plan-blitz/SKILL.md` (the `npx skills` side-by-side layout);
missing — `not installed` in the Planner prompt and one warning line to the user, not a stop.
Pass names/sources per role, including empty sets.

## Terminal identity

For each terminal role, retain the run ID and the exact Orca workspace, host, handle,
PTY and incarnation issued at launch. Chat roles use their structured launch receipt
and session mailbox. Resolve a managed terminal by run and role through the
[terminal lifecycle helper](references/terminal-lifecycle.md). Titles are display labels.

After a confirmed exit or stale incarnation, the Coordinator can replace that single
terminal in the same run. Establish that previous children and writes have stopped
before allowing new writers. Carry the last plan, report, snapshot, authorized cycle
and outstanding delivery receipts into the replacement. Broadcast the verified
`SERVICE: ROLE_HANDLE_REPLACED` contract to every active role. Reuse evidence with
matching scope and snapshot. Settle an accepted but unconfirmed assignment from
the old session's reports or explicit receipt before dispatching it again.

## Delivery between terminals

The addressee is always a handle from the prompt. A role gets its own handle in the
first prompt ("yours" in the TERMINALS line) and writes it into every request it waits
for a reply to. A reply in your own terminal is not delivered: another role will not
see it. For a stale or missing address use Terminal identity above. If recovery cannot
establish the exact address, retain the payload and report `BLOCKED`.

The role sends the message itself, without subagents. For a terminal recipient,
use `orca terminal send`; for a chat recipient use `orca orchestration send`.
Use the helper below for `FINAL_READY` so it checks the Implementer reply address
before dispatch. For other contracts it selects the command by the explicit destination,
uses the session's resolved CLI, and passes stdin as one argument without shell
expansion (including quotes, `$`, backticks and trailing newlines):

```bash
node '<absolute skill-dir>/scripts/send-handoff.mjs' --to '<exact recipient address>' <<'ORCA_POD_PAYLOAD'
<payload>
ORCA_POD_PAYLOAD
```

Choose a heredoc delimiter that does not occur on a line in the payload, or
redirect a prepared payload file into stdin. Keep the workspace address and its
environment with each role. For a terminal on a paired Orca, pass the address's
`--environment` selector; for a chat on a paired server, when sending from an
agent on another Orca use `--on <paired-server>` instead: `--environment` runs
the mail command on that server and does not deliver it from the agent. When
roles run on the same Orca host, use that host's local route (`--environment local`
where necessary to override inherited remote settings). `local` is relative to
the machine executing the command, never a portable host ID. Never infer a host
from the active tab. `--on` and `--environment` cannot be combined in the helper.

Terminal addresses are `term_…`. Chat addresses are the exact
`orca_session_id:<sessionId>` mailbox supplied by Orca; do not use a chat tab ID,
provider thread ID, or invent a terminal handle. `terminal read`, `wait`, `show`
and the Planner mode helper cannot operate on chats. The legacy `TERMINALS:`
label in handoff contracts carries explicit addresses, not shell variables.

Terminal delivery requests `--wait-submit 5`: `accepted: true` proves input
acceptance; `turn_started` proves the turn started. For `provider: unsupported`,
`input_accepted` is the highest transport confirmation that provider offers. A
reply or a report for the same plan/stage/attempt confirms work at the receiver.
Silence, an idle terminal and a wait timeout do not justify another submission. Chat delivery preserves the
Orca mailbox receipt; successful enqueueing is not proof of task completion.
Act on chat messages when Orca delivers them; no terminal polling for chats.

An accepted send is not repeated because of silence/timeout. On an ambiguous
transport error, use the same destination, host and payload with
`--retry-request <id>` from the receipt. Without a replay ID do not blindly
resend. One replay attempt; a second error — stop and show the user the payload.
The helper preserves the full receipt and never retries automatically.

### Chat callers and context transfer

The Coordinator can run in a chat without a PTY. It does not need its own
terminal handle to create role terminals or send their assignments. Role
bootstrap follows each resolved role's `surface`. A mixed pipeline uses the same
contracts and approvals. `--resolve` reports actual access and helper enforcement:
chat roles require the Orca runtime, not a locally installed provider executable.
The runtime checks chat/provider/model availability at launch; never silently
replace a requested chat with a terminal or silently substitute a model.

Shell variables and `export` do not transfer between windows or separate tool
calls. Pass the resolved profile, LANGUAGE, reviewMode, skill paths, report path,
addresses and task text explicitly in each first contract. Run every launcher in
the target project directory; the new terminal's process supplies its own Orca
identity. Never copy the caller's session/PTY identity into a new role. Use absolute,
shell-quoted paths in launch commands; values remembered by the agent must be
substituted as literal arguments, not assumed to survive in a later shell.

## Terminal setup and Coordinator exit



Add `.orca-pod/` to the project's `.gitignore` (in `test` — the sandbox's):
`<skill-dir>/../orca-pod-setup/scripts/ensure-gitignore.sh <project-root>` (skip it without Git). The script is
idempotent and changes only an existing `.gitignore`; the Coordinator keeps configuration migration separate from project code. Report `ADDED` to the user in one line, `OK` and `SKIP` —
silently. No script — a warning, not a stop.

This is a new pipeline. Create fresh role sessions in the exact workspace. Generate one UUID for the run. Use the same run ID for every role, including replacements. Get the role list, surface and effective access from the resolved profile above.

For each **chat** role:

1. From the project root on the target execution host run `node '<absolute skill-dir>/scripts/launch-provider.mjs' --role <role-key> --profile <selected> --coordinator --worktree '<exact selector>' --environment '<address.environment>'`. The environment is relative to the machine executing the command. Paths in the bootstrap must exist on that host; do not reuse local paths on a remote host.
2. Record the complete receipt: `result.outcome`, `result.operationId`, and
   `pod.address` (`orca_session_id:<sessionId>`). The helper sends only bootstrap
   instructions; no task starts until the first full contract arrives. A receipt
   with `prompt.outcome: journaled` confirms that bootstrap was queued.
3. Use `pod.address` in the contracts, including the role's own address. Do not
   call terminal show/wait/read or the Codex Plan helper on it. Rename it, if
   needed, with `ORCA chat rename --session <sessionId> --name <role> --json`.
4. A lost launch response is replayed only with `--retry-launch <operationId>` and
   the exact original role/profile/workspace and unchanged configuration. Keep the
   original receipt. If Orca falls back to a terminal, the launcher stops before
   sending work; report the mismatch and ask how to proceed. Do not relaunch blindly.

For each **terminal** role, keep the provider launcher and its native settings:

1. From the target project root on its execution host run `node '<absolute skill-dir>/scripts/role-terminal.mjs' create --run <uuid> --role <role-key> --profile <selected> --worktree '<exact selector>'`. It starts the provider inside the newly created pane and verifies that pane’s identity.
2. Retain the receipt and use `role-terminal.mjs resolve --run <uuid> --role <role-key>` to look up the current verified address, PTY and incarnation. After an ambiguous create response, resolve the original run and role before taking further action.
3. Record the launch stage, requested settings, observed model/thinking and helper status separately. Missing observations remain unknown. `provider_spawned` confirms a process launch. A turn requires a delivery observation, a reply, or an artifact tied to the assignment.
4. `ORCA terminal wait --terminal <handle> --for tui-idle --timeout-ms 60000 --json`;
   readiness is `satisfied: true`. `blockedReason: "agent-trust-workspace"` — the
   role's agent (Codex, Claude Code) asks whether to trust the folder: do not send the
   prompt, ask the user to answer in the `<title>` terminal and repeat wait after
   their answer. For Codex's hook trust screen, have the user inspect the
   session-local orca-pod Stop hook. If the user declines the hook, stop the
   Codex Planner handoff with the reason. Leave other hook trust settings alone.
5. For a Codex Planner, run `node <absolute skill-dir>/scripts/codex-planner-mode.mjs --prepare <planner-handle>` before reporting readiness or delivering the first task. It uses `/plan` and verifies `/status` in that terminal. If mode verification fails, stop the handoff and report the exact error. Send the first task once after successful preparation using the normal delivery contract. Other roles skip this step.

Role keys: planner, implementer, reviewer, chief_reviewer. Use the [terminal lifecycle guide](references/terminal-lifecycle.md) to inspect or replace a role safely. The configured reviewers are
prepared at bootstrap but receive work only on a review request.
Pass the path `<project-root>/.orca-pod/reports/`, the profile, `reviewMode`, the subagent
limit (`maxSubagents`) and `LANGUAGE` in the first prompts.

Without a task source after the preflight, report `TERMINALS READY`: the next input is
a RAF path or a description. With a task, determine `LANGUAGE` (section "Language:
LANGUAGE") and send Planner one full prompt per the contracts. After accepted:

```text
PLANNER DISPATCHED — COORDINATOR EXITING
Profile: <selected>; concurrent subagents: up to <maxSubagents> per role; effective access: <per role, from --resolve>
Language: <tag>
Run: <uuid>; workspace: <exact selector and host>
Planner: handle=<handle>; ptyId/incarnationId if available; delivery stages=<observed>; turn=<confirmed|unknown>
Implementer: handle=<handle>; Reviewer: handle=<handle> | not configured; Chief Reviewer: handle=<handle> | not configured
Review mode: <reviewMode — who accepts stages and who issues the final verdict>
Skills: <role → exact name/source>
Review reports: <absolute path = <project-root>/.orca-pod/reports>
Next handoff: Planner → Implementer.
```

The Coordinator exits after dispatch. Resume the Coordinator only for an explicit operational request such as replacing a failed role.

## Test mode: `test`

`/orca-pod test` runs the whole flow on a built-in demo task in the sandbox
`~/orca-pod-test` — the current project is not changed. The task
([TASK.md](assets/test/sandbox/TASK.md)) covers all branches: three independent TODOs
(a parallel wave of workers), a dependent TODO (the second wave), the shared
`src/index.js` (integration), `node --test` as the final check (`TASK.md` asks for tests
(item 6), so the plan says `tests: requested`). The Implementer gets a
hidden defect ([implementer-seed.md](assets/test/implementer-seed.md)) so that the
review goes through the cycle "finding → fix → registry check". The expected course —
[EXPECTED.md](assets/test/EXPECTED.md).

The Coordinator in `test` is a regular start with the following differences:

1. After the Orca preflight run
   `node <skill-dir>/scripts/test-sandbox.mjs prepare --config <activePath>` (`activePath` —
   from `node <skill-dir>/scripts/config-location.mjs where`; without `--config` if there is no file). The script creates or resets the
   sandbox and makes a baseline commit — the only allowed Git write, only
   inside the sandbox. From the JSON take `dir`, `task`, `config`, `reports`, `seed`, `expected`.
   Coordinator in Codex: the sandbox is outside the working folder, and in the Codex
   sandbox writing there and git commit require elevated privileges — request a retry with
   elevated privileges (Codex will ask the user) or ask to start Codex with `--add-dir ~/orca-pod-test`.
   Do not bypass the sandbox.
2. `config: missing` → invoke orca-pod-setup with the root `dir` (the form is launched
   from the sandbox). After that resolve/validate — from `dir`.
3. No `dir` in `ORCA repo list --json` — `ORCA repo add --path <dir> --json`.
4. Do not ask the skills question: the additional sets are empty, the Planner's
   `using-superpowers` and `plan-blitz` stay. The profile question — as usual, if the sandbox config
   has several.
5. From `dir`, resolve the sandbox’s exact workspace selector and create the role sessions as in Terminal setup. Use `reports` from the prepare result.
6. The task source is `task`. Add a block to the Planner's first prompt:
   `TEST MODE: sandbox <dir>. Spec and plan approvals are given by the user, as usual.
   In the first Implementer contract add the line "TEST MODE: read <seed>";
   do not read the file itself and do not mention it in spec/plan.` In `self` mode do not
   add the seed line: the defect is checked by an independent review, and the self-check
   is static.
   `LANGUAGE` — by the general rule (section "Language: LANGUAGE"): `TASK.md` is the
   skill's demo task, not user text, so with `language: auto` the user's own messages in
   this Coordinator session decide (for example, the answer to the profile question), and
   only when there are none is it `en`; an explicit tag from the config wins.
7. Add to the exit message: `Expected course: <expected>. After the final
   verdict — /orca-pod test check` (if a profile other than the default is selected —
   `test check --profile <selected>`).

Reviewers do not know about the defect and review by the usual rules.

- `test check [--profile <name>]` — `node <skill-dir>/scripts/test-sandbox.mjs check [--profile <name>]`
  (the review mode is taken from this profile, without the flag — from active_profile): PASS/WARN/FAIL by
  modules and criteria, `node --test` and the check of its own mode: batch review,
  round limits, catching and fixing the defect, a repeat round by the registry and
  FINAL_APPROVED — or, in `self` mode, the self-check reports and SELF_VERIFIED.
  The report's verdict is read from the `Verdict:` line (exactly one verdict token), and
  the caught defect is detected by the finding line (`R<n>`, `BLOCKER`/`MAJOR`) with `chunk` and
  `AC-C2` (or `2.5`, `integer`) — review-protocol §7; so the check does not depend
  on `LANGUAGE`.
  Show the user the result and all FAIL/WARN.
- `test reset` — only `prepare` (with the same `--config`), no terminals.
- The `--dir <path>` option of both commands is another sandbox; the script does not
  touch a foreign directory without the `.orca-pod-sandbox` marker.

## Planning

Use the shared [planning workflow](references/planner-work.md#planning-workflow)
with the managed document, approval and handoff rules below.

Invoke `using-superpowers` first, then the agreed Planner skills and the mandatory
brainstorming (Pi and Codex — `$superpowers:brainstorming`, Claude Code —
`Skill brainstorming`). Use the selected specializations only when effective
policy permits; otherwise do the research inline.

**Codex Plan document saves (terminal surface only).** Start and conduct planning and blitzes in verified
Plan. Before the first blitz, after any answer-driven revisions, and before
approval of the exact final versions, finish the Plan turn with the marker
`ORCA_POD_PLANNING_SAVE` on the first line of the final assistant message, followed
by a JSON object. Its `documents` array has entries `{path, content, expectedHash}`
with project-relative Markdown paths under `docs/superpowers/specs/` or
`docs/superpowers/plans/` (or `.orca-pod/specs/`, `.orca-pod/plans/`,
`.orca-pod/reports/`). `expectedHash` is null for a new file or the SHA-256
of the current bytes. `continuation` names the next planning step. Emit the raw
JSON without a code fence. Use no mutating tool to queue the save. The
session-local Codex Stop hook reads the final message and waits for idle,
verifies Default in the same session, saves just those documents, returns to Plan
and sends the continuation only after verifying Plan. Report the result-log path
if the save or return fails. Wait for `PLANNING DOCUMENTS SAVED` before asking for
approval or handing off. Never submit application changes through this phase or
choose Codex's plan implementation action. Use fresh paths for revisions of
already approved immutable documents.

**Chat Planner.** Plan and run blitzes in the chat. Before approval, edit only the
specification and plan documents, never application code. Save documents using the
chat's file tools and show the actual paths before asking for approval. Do not emit
`ORCA_POD_PLANNING_SAVE` or invoke the terminal Stop hook: neither is installed in
chat sessions. If the host is in a mode that forbids document writes, ask the user
to switch to a writable mode and wait; do not bypass host restrictions. Approvals,
immutable versions, and the Implementer handoff remain the same.

Write the specification without Git writes: the RAF path or the verbatim
TASK DESCRIPTION, constraints, agreed requirements. Right after writing it, print its path on a separate line,
`SPEC WRITTEN: <absolute path>`, so the user can open the document the blitz will ask about. If Git does not
show the file (no Git, or its folder is ignored: `git check-ignore -q <path>` succeeds), add one line that it
will not appear among the changes in git or the IDE and is opened by this path. Inline self-review for the task,
criteria and feasibility → `SELF-REVIEW: no issues` or `SELF-REVIEW: fixed <list>` →
plan-blitz over the specification and design (one blitz for a combined document) (Pi — `/skill:plan-blitz`, Claude Code — `Skill plan-blitz`, Codex —
`$plan-blitz`): rounds of multiple-choice questions whose last window is the user approval in the
Planner's visible terminal. If plan-blitz is `not installed` (the REQUIRED PLANNER SKILLS line), warn
the user in one line and ask for approval in plain text; this is not a stop.

For every spec, plan and revision, show the exact versioned path, current
map/overview and resolved decisions before the approval prompt. An earlier
"approved" belongs to the preceding discussion. Ask once on the displayed version.
Record both decisions in the handoff as `approval=<version>@<round>` with the path.
The plain-text fallback uses the same sequence and records `@text`. A changed
version needs its own presentation and decision.

Then writing-plans (Pi and Codex — `$superpowers:writing-plans`, Claude Code —
`Skill writing-plans`). Each TODO:

- `todoId`, goal and boundaries, independent acceptance criteria;
- `dependsOn` — the TODOs without whose result this one cannot start;
- `writeScope` — the files/directories that **only** this TODO changes;
- public API additions required by the criteria, including method names/signatures
  and affected consumers. Implementation details within the agreed module stay
  inside that TODO. An unplanned public interface change goes back to Planner;
- shared files (DI/routing/registries, dependency manifests, lockfiles,
  code generation, localizations) — a separate `integration` item owned by the Integrator;
- stop conditions.

From `dependsOn` and non-overlapping `writeScope`s derive the **waves**: the TODOs of one
wave are independent and are executed in parallel. A TODO is a complete verifiable
result, not a line and not a set of unrelated functions. By default the plan is one
stage (`all`) with one batch review. The Planner may split a large plan into stages
with a review checkpoint if the later stages build on the results of the earlier ones
and an error there would be expensive. Specify `verificationChecks` — the stack's static
checks (analyzer, linter, typecheck), consistent with the project's constraints; test
commands only with `tests: requested` — or an empty list with `verificationRationale`.
In `self` mode an empty list is not allowed: the static checks are the only
verification of the result. Write the plan's `tests:` line (Invariants, "Tests only on
request"): with `not requested` the plan has no test TODOs, no failing-test steps and
no edits to existing tests; with `requested` — only the tests the user asked for, and
no new test framework without their consent. Record `profile:`, `additional skills:`
(names/sources per role, or `none`) and the `tests:` line in the versioned plan.

Print `PLAN WRITTEN: <absolute path>` after writing the plan, with the same line about Git when it applies.
Inline cross-review of the plan against the approved specification and design (scope, files, order, waves, risks,
checks) → plan-blitz over the plan, whose last window is the user approval. The approved
spec/plan are immutable versions with
absolute paths in the project; earlier versions are not overwritten. Then one
full Implementer contract and:

```text
IMPLEMENTATION HANDOFF SENT — PLANNER IDLE
Spec path: <immutable absolute path>
Plan path: <immutable absolute path>; Plan version: <planVersion>
Implementer: handle=<handle>; Reviewer: handle=<handle> | not configured; Chief Reviewer: handle=<handle> | not configured
Planner is available for a verified PLAN_REVISION_REQUIRED or a targeted clarification. Coordinator has exited.
```

The Planner waits for a verified replan or a targeted knowledge question. Do not implement TODOs or poll the Implementer.

## Review modes

The mode is set by the set of roles in the selected profile (`launch-provider.mjs --roles --profile` →
`reviewMode`); the Coordinator passes it in the first prompts.

| Mode | Roles | Who accepts the stages | Who issues the final |
| --- | --- | --- | --- |
| `full` | Reviewer + Chief Reviewer | Reviewer (≤ 3 attempts) | Chief Reviewer — `FINAL_APPROVED` (≤ 2 attempts) |
| `reviewer` | Reviewer only | Reviewer (≤ 3 attempts) | Reviewer — `FINAL_APPROVED` |
| `chief` | Chief Reviewer only | Chief Reviewer (≤ 3 attempts) | Chief Reviewer — `FINAL_APPROVED` |
| `self` | no reviewers | Implementer — self-check (≤ 3 attempts) | Implementer — `SELF_VERIFIED` |

| Mode | Owner of cumulative diagnostics | Final attempt limit |
| --- | --- | --- |
| `full` | Reviewer on the first review of the last stage | Reviewer 3; Chief 2 |
| `reviewer` | Reviewer | 3 including last-stage review and final diagnostics |
| `chief` | Chief Reviewer | 3 including last-stage review and final diagnostics |
| `self` | Implementer | 3 including last-stage self-check and final diagnostics |

These limits apply per review cycle. Only an explicit user decision after a
`BLOCKED` verdict opens a scoped `USER_AUTHORIZED_CONTINUATION`. Keep the
previous report and open IDs. Restart the cycle attempt count at 1 and continue
the artifact number in filenames. See [review-protocol.md](references/review-protocol.md).

The Planner specifies diagnostic owner, scope, exact permitted read-only checks,
timeout, fallback and required coverage. During implementation and earlier
stages use targeted diagnostics for specific problems. On attempt one of the last
stage the owner checks the cumulative task scope. After a fix, verify the delta
and consumers affected by changed interfaces. In `full`, Chief reads Reviewer
evidence and verifies Chief-requested fixes itself. See [review-protocol.md](references/review-protocol.md).

### Implementer self-check (`self` mode)

The Implementer owns diagnostics and the verdict. A selected `verifier` may
check acceptance criteria or exact approved read-only commands; it does not
load Lens. Record `S<n>` findings and up to three attempts using the report
format. Use `SELF_VERIFIED` for complete verification, `CHANGES_REQUESTED` for
blocking findings under the limit, or `COMPLETED_UNVERIFIED` when the conditions
in the protocol are met. The result is a self-check.

## Implementer = Integrator

Use the shared [implementation workflow](references/implementer-work.md#implementation-workflow)
with the managed constraints, checks and handoffs below.

Read the plan, the selected skills, the contract and [subagents.md](references/subagents.md).
Record the baseline once per stage: `HEAD=<sha>` and the list of files already dirty
before the start (`git status --porcelain`); without Git — section "Project without Git". Do not count `.orca-pod/` in the baseline and in
`git status` checks: these are pipeline reports, not project changes.

**Waves.** For each wave of the current stage:

1. If effective policy allows `worker`, launch **in parallel** one `worker` per TODO of the wave (up to N
   at once — the profile's `max_subagents`, the rest as slots free up). The assignment: the whole TODO,
   the criteria, `writeScope` as the exclusive write zone, the needed places of
   the spec/plan, the project's constraints, the allowed local checks, the report
   format. A small TODO can be done inline, several small ones of one area — by
   one worker.
2. While the wave runs, answer the children's questions; decisions outside the plan
   go to the user or the Planner (PLAN_REVISION_REQUIRED), not silently.
3. After the wave: read the reports, check `git status` against the zones, make the
   `integration` edits and the out-of-zone changes requested by workers. A failed or
   incomplete TODO — one retry of the worker with a refined assignment, otherwise inline.
4. Move to the next wave only when all TODOs of the current one are finished.

With `use_subagents: false` or without a `worker` — the same waves sequentially inline.

**Checks.** After the last wave of the stage (or only of the last stage — as
specified in the plan) run the approved `verificationChecks` yourself, fix what they
report, record the actual commands/results/skipped with reasons. Keep diagnostics targeted until the final stage. These are the plan's
commands, not a review: with a Reviewer or Chief Reviewer do not launch `verifier`,
review or audit lanes and do not read the diff in search of defects (Invariants, "The
reviewers check the code"); `scout` can clarify assignments and research bounded references, they do not
audit finished code. Tests — only as the plan's
`tests:` line allows (Invariants, "Tests only on request"): with `not requested` neither
you nor the workers write, change or run tests or follow TDD, a worker's task carries
`Tests: not requested`, and the report lists tests as skipped — not requested.

**Review.** Wait for all children, stop writing and send the stage reviewer of your
mode (Reviewer in `full`/`reviewer`, Chief Reviewer in `chief`) **one**
REVIEW_REQUEST for the whole stage: TODO → files, baseline, checks, deviations from
the plan. Before each request, save the frozen snapshot (or the path/change list
without Git) under the artifact number. Attach each executed check’s exact command, exit code, output reference
and snapshot. Without an output reference mark the result as reported by its
owner. Include final-stage marker, cumulative additions/changes/renames/deletions, affected consumers and planned diagnostics. Do not send one TODO at a time for review. Do not change code until the verdict.
In `self` mode, instead — the self-check (section "Review modes").

- `CHANGES_REQUESTED` — fix **only the listed blocking** ids
  (non-blocking ones optionally, if cheap and safe). Independent groups of
  fixes may use the selected `worker` when allowed, with non-overlapping files. Then a
  repeat REVIEW_REQUEST with an answer for each id: `FIXED` / `DISPUTED` /
  `SKIPPED` (non-blocking only), the fix delta, affected consumers and a list of other changes.
- After an intermediate `APPROVED`, open the next stage. After the last stage in
  `full` mode, wait for the Chief Reviewer’s verdict. Only the Reviewer sends the
  initial `FINAL_READY` to the Chief Reviewer.
- `PLAN_REVISION_REQUIRED` — freeze the work, wait for a new plan version.
- `EVIDENCE_GAP` — specify affected TODOs, missing evidence, its provider, the
  condition for resuming, and independent TODOs that may proceed. Track dependent
  work and the gate at review. A confirmed plan error still goes to Planner.
- `BLOCKED` — wait for the user's decision. For scoped continuation use the
  [handoff contract](references/handoff-contracts.md).

The Chief's `CHANGES_REQUESTED` is handled the same way, but the repeat request goes
directly to the Chief Reviewer (CHIEF_FIX). Do not change the scope/approved plan silently.

## Reviewer: batch review

Work strictly by [review-protocol.md](references/review-protocol.md). In brief:

- the first round: patch snapshot → parallel `reviewer`-lanes (by TODO, seams,
  risk zones, when allowed) → consolidation and deduplication → classification
  by the scale → report → verdict;
- in `CHANGES_REQUESTED` — a numbered list of **blocking items only** `R<n>`:
  what is wrong, where, the scenario, the minimal fix;
- a repeat round — only the registry check (`CLOSED`/`NOT_FIXED`/`PARTIAL`)
  and regressions inside the delta; new findings on already reviewed code outside the delta —
  only `BLOCKER` with the `missed-earlier` mark;
- at most three attempts per stage per cycle. On exhaustion write the `BLOCKED` report and send its path to the user. A verified user decision naming unresolved findings opens the next bounded cycle;
- `APPROVED` of the last stage: in `full` mode — a request to the Chief Reviewer
  (`FINAL_READY`). After delivery, notify the Implementer that the request was sent.
  The Chief Reviewer issues `FINAL_APPROVED` in this mode.
  In `reviewer` mode (Chief not configured), perform the final check yourself per
  review-protocol §6 and issue `FINAL_APPROVED` / `CHANGES_REQUESTED`.

Use the planned read-only checks and record unsupported coverage and freshness.
You own the cumulative pass only once, on the first attempt of the last stage.
Reviewers run tests only if the plan permits them and the user requested them.
Never use fix, format, build, or installation commands as diagnostics.

## Chief Reviewer: chief final review

Apply the shared [review method](references/review-protocol.md#review-work)
within the review protocol below.

An optional role on a stronger model than the Reviewer; it does not write code. In
`full` mode it does not take part in stage review; in `chief` mode (Reviewer not
configured) it first conducts the batch stage review itself per the "Reviewer"
section and review-protocol §3–5 — REVIEW_REQUEST comes directly to you. On
FINAL_READY (or after `APPROVED` of the last stage in `chief` mode): the last
Reviewer report (the full registry), spec/plan, the Integrator's report, then **in
parallel** lanes by code area and `evidence-auditor`, when selected and available. Check that the blocking `R<n>` are closed and have not returned, assess the
code as a whole. Write `chief-attempt<N>.md` in full mode or `final-attempt<N>.md` in chief-only mode and issue the verdict:

- **FINAL_APPROVED** — no blocking findings and required verification is complete;
- **COMPLETED_UNVERIFIED** — required checks remain unavailable after bounded retry/fallback, with no unresolved blocking findings or other obligations;
- **CHANGES_REQUESTED** — a list of blocking `C<n>`; the Integrator fixes and
  sends CHIEF_FIX directly to you; verify the registry, fix delta and affected consumers;
- **PLAN_REVISION_REQUIRED** — a proven plan error → the Planner by handle;
- **BLOCKED** — blocking findings after the applicable cycle limit (two in `full`, three in `chief`) or an unresolvable conflict.

Send the verdict to the Implementer by the handle from FINAL_READY (in `chief` mode —
from REVIEW_REQUEST) with the `send-handoff.mjs` helper (`orca terminal send` for terminals, `orchestration send` for chats): the role will not see
output in its own terminal. A previous FINAL_APPROVED does not cover new changes.

## Review reports

`<project-root>/.orca-pod/reports/<planVersion>/` — in the project, not in the skill
folder. Implementer creates the directory when saving evidence and the first review
snapshot. Reviewer validates the snapshot and writes each verdict. `ensure-gitignore.sh`
adds the `.orca-pod/` folder to the project's `.gitignore` only when the project already
has one (the script never creates the file); without a `.gitignore` the reports are not
ignored, and the user adds `.orca-pod/` before committing. Files, template and registry —
[review-protocol.md §7](references/review-protocol.md). Reports are immutable; each
contains the full registry, so the last one is enough for the next round and for the Chief.
The Planner reads them on replan; the Implementer — by the link from the verdict.

## Return to Planner: PLAN_REVISION_REQUIRED

The reviewer records a proven plan error and the area of revision; the Implementer is
frozen; one message to the current verified Planner address. Recover a dead terminal
using Terminal identity. The Planner drafts the
revision at its new versioned paths, gets explicit approval (plan-blitz over the changed items only), then freezes
the displayed spec/plan versions and tells the Implementer the new version and
`affectedTodoIds` (including transitively dependent ones). The
affected TODOs are implemented and reviewed again; the registry for the unaffected
ones is kept. The user's refusal keeps BLOCKED.

## Completion

Only after the mode's final verdict (`FINAL_APPROVED`, `SELF_VERIFIED`, or
`COMPLETED_UNVERIFIED`) the Implementer reports the review mode, changed files and waves in `LANGUAGE`. Include
`launched_total`, `peak_concurrent`, reasons for inline work when delegation was enabled, checks run/skipped,
the verdicts and rounds of review or self-check, open non-blocking findings
(`ACCEPTED_RISK`), plan revisions, report paths and the final status. No final
verdict — no COMPLETED, even with green checks. On an ambiguous process/delivery —
BLOCKED. A new task requires a new workflow launch.
