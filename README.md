<p align="right"><b>English</b> · <a href="README.ru.md">Русский</a></p>

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.svg">
    <img src="assets/hero-light.svg" alt="orca-pod">
  </picture>
</h1>

<p align="center">
  <a href="#install"><img alt="agents: Claude Code, Codex, Pi, Qoder, OMP" src="https://img.shields.io/badge/agents-Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20Pi%20%C2%B7%20Qoder%20%C2%B7%20OMP-3FE0C5?labelColor=0B2230"></a>
  <img alt="node: 24 or newer" src="https://img.shields.io/badge/node-%E2%89%A5%2024-3FE0C5?labelColor=0B2230">
  <a href="LICENSE"><img alt="license: MIT" src="https://img.shields.io/badge/license-MIT-3FE0C5?labelColor=0B2230"></a>
</p>

<p align="center">
  <a href="#standalone-roles">Standalone roles</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#project-memory">Project memory</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#why">Why</a> ·
  <a href="#helpers">Helpers</a> ·
  <a href="#pi-question-window">Pi question window</a> ·
  <a href="#plan-blitz">Plan blitz</a> ·
  <a href="#test-mode">Test mode</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#troubleshooting">Troubleshooting</a>
</p>

**orca-pod** provides four coding roles for Claude Code, Codex, Pi, Qoder and OMP.

- **One role in your current chat.** Start with a planner, an implementer or either reviewer. The role returns a plan, a working change or a review report. You decide who gets it next. Install just the role you need and its dependencies. [Set up a standalone role](#standalone-roles)
- **A team in Orca.** For a multi-stage task, the managed Pod opens separate sessions, hands the approved plan to the implementer and routes changes to your selected reviewers. Each role can use its own model and reasoning level. [Managed Pod quick start](#quick-start)

The setup form supports **up to five profiles**, **three preset helper specializations per role** and
**any number of custom helpers**. Define a helper's role and instructions in the form, choose its model and
thinking, and save it with the project. Concurrent helpers are controlled separately: **6 by default, 1–100**.

The managed Pod uses the seven skills below. See [Standalone roles](#standalone-roles) for the four
skills you can invoke directly in an open chat.

| Skill | What it does for you |
| --- | --- |
| [`orca-pod`](skills/orca-pod/README.md) | Runs a task. The session where you start it acts as the Coordinator: it opens one Orca terminal per role and hands the task to the Planner. |
| [`orca-pod-setup`](skills/orca-pod-setup/README.md) | Writes the project's config file, `.orca-pod/orca-pod.yaml`, through a browser form. |
| [`orca-pod-memory-migrate`](skills/orca-pod-memory-migrate/SKILL.md) | Migrates legacy project knowledge on manual request, preserving worktree search choices. |
| [`orca-pod-memory-maintenance`](skills/orca-pod-memory-maintenance/SKILL.md) | Checks sources, conflicts, Wiki edits and cleanup within a chosen budget. |
| [`orca-pod-form`](skills/orca-pod-form/README.md) | Reopens the form in an already configured project without repeating setup. See its [skill instructions](skills/orca-pod-form/SKILL.md). |
| [`plan-blitz`](skills/plan-blitz/README.md) | Walks you through a spec or a plan before you approve it, with multiple-choice questions only where there is a real choice. |
| [`orca-pod-memory`](skills/orca-pod-memory/README.md) | Keeps project knowledge and task results searchable in local files. See its [skill instructions](skills/orca-pod-memory/SKILL.md). |

## Quick start

**1. Install.** You need [Orca](https://www.onorca.dev) (the app that runs the agent terminals; its `orca` command must be on `PATH`),
Node.js 24 or newer and git for the installer (your project does not have to be a Git repository);
[Requirements](#requirements) lists the rest.

```bash
npx skills add Salesao/orca-pod -g -y -s orca-pod orca-pod-setup plan-blitz orca-pod-memory orca-pod-memory-migrate orca-pod-memory-maintenance orca-pod-form -a claude-code codex pi qoder && node "$HOME/.agents/skills/orca-pod-setup/scripts/ensure-pi-task.mjs"
```

**2. Configure.** Open your project and run `orca-pod-setup`. In [Project memory](#project-memory),
keep **Basic** for local keyword search or choose **Local AI** for cross-language search.
Generate the YAML and let the agent save the configuration and build the index.

**3. Run a task.** Give it a description, or the path of a RAF task file (your raw, unpolished spec in your own words;
the Planner turns it into a proper spec and plan). A path takes priority over text.

```
/orca-pod Add CSV export to the reports page
```

| | Claude Code | Codex | Pi |
| --- | --- | --- | --- |
| **Configure** | `/orca-pod-setup` | `$orca-pod-setup` | `/skill:orca-pod-setup` |
| **Run** | `/orca-pod <task>` | `$orca-pod <task>` | `/skill:orca-pod <task>` |

After full setup, reopen only the form with `orca-pod-form`:

| Claude Code | Codex | Pi | Qoder | OMP |
| --- | --- | --- | --- | --- |
| `/orca-pod-form` | `$orca-pod-form` | `/skill:orca-pod-form` | `/orca-pod-form` | `/skill:orca-pod-form` |

OMP needs the additional link described in [Install](#install). The form-only skill does not rerun setup.

Then switch to the Planner session in Orca. The Planner writes the spec and the plan and asks you multiple-choice
questions before each approval (a [plan blitz](#plan-blitz)); after you approve, the Implementer carries the plan
out. The run ends with a terminal status: `FINAL_APPROVED` (the final reviewer approved), `SELF_VERIFIED` (there
are no reviewers and the Implementer's self-check passed), `COMPLETED_UNVERIFIED` (required checks unavailable after retry and fallback) or `BLOCKED` (the review did not reach agreement; you
decide). Not ready for real work? Try the built-in demo first: [Test mode](#test-mode). More in
[Install](#install), [First run](#first-run) and [Running a task](#running-a-task).

## Standalone roles

The agent in your current chat takes the role. You can start with any of the four in a project
without an Orca profile or running Orca app.

| Skill | Input and result |
| --- | --- |
| [`pod-planner`](skills/pod-planner/SKILL.md) | Give it an idea, task or requirements file. It returns an agreed plan you can pass to an implementer. |
| [`pod-implementer`](skills/pod-implementer/SKILL.md) | Give it a task, a plan or a review report. It implements the work and reports checks and open issues. |
| [`pod-reviewer`](skills/pod-reviewer/SKILL.md) | Give it current Git changes or a comparison. It returns a findings report. |
| [`pod-chief-reviewer`](skills/pod-chief-reviewer/SKILL.md) | Give it changes and, if available, the previous report or task criteria. It also checks the previous findings or criteria you supply. |

To install a standalone role or add one to an existing managed Pod installation, name it
alongside the shared `orca-pod` skill. The example installs `pod-reviewer`. To try the
calculator walkthrough below, also list `pod-implementer` and `pod-chief-reviewer` before `-a`.

```bash
npx skills add Salesao/orca-pod -g -y -s orca-pod pod-reviewer -a claude-code codex pi qoder
```

For Planner, install `plan-blitz` with it and make Superpowers' `using-superpowers`,
`brainstorming` and `writing-plans` skills available to the same host. Follow the
[Superpowers installation guide](https://github.com/obra/superpowers#installation) for hosts with
a native package or plugin. You can also install the three skills with the skills CLI, for example
for Qoder. Planner can ask for approval in plain text if `plan-blitz` is missing.

```bash
npx skills add Salesao/orca-pod -g -y -s orca-pod pod-planner plan-blitz -a claude-code codex pi qoder
npx skills add obra/superpowers -g -y -s using-superpowers brainstorming writing-plans -a qoder
```

For OMP, run the matching command above and link its installed skills from
`~/.agents/skills/` into `~/.omp/agent/skills/`. For Planner, also install
the three Superpowers skills above and link them alongside it. Here is the
Reviewer example. For another role, change the name in the list. For Planner,
use `orca-pod pod-planner plan-blitz using-superpowers brainstorming writing-plans`.

```bash
mkdir -p "$HOME/.omp/agent/skills"
for skill in orca-pod pod-reviewer; do
  source="$HOME/.agents/skills/$skill"
  target="$HOME/.omp/agent/skills/$skill"
  if [ -f "$source/SKILL.md" ] && [ ! -e "$target" ] && [ ! -L "$target" ]; then
    ln -s "$source" "$target"
  fi
done
```

The install commands can target just the agent you use. Open a new chat after
installation. In an open Pi session use `/reload`, or in Qoder CLI use
`/skills reload`. Replace `pod-reviewer` with the role you installed.

| Host | Install target | Example in the chat |
| --- | --- | --- |
| Codex | `-a codex` | `$pod-reviewer` |
| Claude Code | `-a claude-code` | `/pod-reviewer` |
| Pi | `-a pi` | `/skill:pod-reviewer` |
| Qoder CLI | `-a qoder` | `/pod-reviewer` |
| OMP | `-a codex` plus the links above | `/skill:pod-reviewer` |

For example, use these three calls in one Codex chat or in separate chats with access to the project:

1. Call `$pod-implementer` and ask for a Node.js calculator in a single `calculator.js` file with four arithmetic operations.
2. Call `$pod-reviewer` and ask it to review the current changes. By default it saves a report under `.orca-pod/reports/standalone/`. In a read-only session it returns the full report in chat.
3. If there are findings, give the report path to `$pod-implementer`. After the fixes, you can give that same report to `$pod-chief-reviewer` to check each finding against its original ID.

For a task that needs planning, start with `$pod-planner` and hand the saved plan to the implementer after approval. The role can propose additional skills and available helpers for specific work. You choose which to use.

Both reviewers default to staged, unstaged and new non-ignored files. With a clean
working tree, choose the comparison to review. Chief Reviewer offers to add
the task, plan or prior report if you have supplied only changes. You can
also explicitly ask for a changes-only review.

See [host verification](docs/compatibility/2026-11-11-provider-capabilities.md#standalone-roles-2026-12-02)
for tested versions. For a managed run with Orca, see [Quick start](#quick-start).

## How it works

<p align="center">
  <img src="assets/pipeline.svg" alt="You run /orca-pod with a task. The Coordinator opens a terminal per role and hands the task to the Planner, which agrees a spec and a plan with you. The Implementer runs the plan with parallel workers and sends one review request per stage. The optional Reviewer checks each stage with parallel review lanes and sends it back for up to 3 rounds. The optional Chief Reviewer does the final review. Each role can delegate to its own helper subagents: up to three presets per role, plus any custom helpers you define. The run ends FINAL_APPROVED, SELF_VERIFIED or BLOCKED.">
</p>

<details>
<summary>Text version of the diagram</summary>

```
You ── /orca-pod <task> ──▶ Coordinator    your own session: checks the config, opens the role terminals,
                                │          hands the task to the Planner and exits
                                ▼
                            Planner        spec + plan (waves of independent TODOs) - you approve them
                                │
                                ▼
                          Implementer      runs each wave with parallel workers, integrates, runs the checks
                                │ one review request per stage
                                ▼
                            Reviewer       parallel review lanes + findings registry          (optional)
                                │ accepted stages
                                ▼
                         Chief Reviewer    final review of all the code, FINAL_APPROVED       (optional)
```

</details>

<details>
<summary>Terms used in this README</summary>

- **Skill**: a folder of instructions (a `SKILL.md` file) that a coding agent loads when you type its name.
- **Orca**: the app that opens and manages the agent terminals; its command is `orca`.
- **Coordinator**: the session where you start `/orca-pod`. It checks the config, opens one terminal per role, hands the task to the Planner and exits.
- **Subagent**: a helper agent that a role starts for part of its work. A **worker** is the subagent that carries out one TODO.
- **TODO, wave, stage**: a TODO is one step of the plan. A wave is a group of TODOs that do not depend on each other and run in parallel; the waves run one after another. A stage is a group of waves that is reviewed together.
- **Lane**: one parallel slice of a review.
- **RAF task file**: your own rough spec, as you described the task: unstructured, even dictated. You pass its path instead of typing the task, and the Planner turns it into a proper spec and plan.
- **Profile**: a named set of roles, agents, models and limits in the config.

</details>

## Why

- **Plan first.** Nothing is implemented before you approve a spec and a plan.
- **Parallel implementation.** The plan is split into waves: groups of independent TODOs (plan steps) that change
  different files. With delegation enabled, the Implementer hands independent TODOs to selected workers and runs
  the waves one after another. With delegation disabled, it does the work inline.
- **No tests unless you ask.** The roles do not write, change or run tests and do not follow TDD; the checks are
  static (analyzer, linter, typecheck). Ask for tests in the task or tell the Planner, and the plan includes them.
- **Batch review.** Reviewers get one request per stage and use parallel lanes when delegation is enabled. Findings go into a
  registry, and only `BLOCKER` and `MAJOR` findings block. Review is bounded: a Reviewer gets up to 3 rounds per
  stage and a Chief Reviewer up to 2 attempts (3 when it is the only reviewer); if it does not converge the run ends
  `BLOCKED` and you decide. You can authorize a new cycle for specific open findings.
  The new cycle starts at attempt 1 and keeps the previous reports and their numbering.
  If a TODO needs external evidence, the role records what is missing and which independent TODOs can proceed.
- **Checks follow the change.** During work, diagnostics target changed files. The last stage gets one cumulative
  pass over all changes. After fixes, checks cover the fix and affected consumers; Chief checks its own late fixes.
  If required checks remain unavailable after retry and fallback, with the work complete and blockers resolved,
  the result is `COMPLETED_UNVERIFIED`.
- **Your choice of review depth**, set by which review roles are in the profile:

  | Roles configured | Mode | Final verdict |
  | --- | --- | --- |
  | Reviewer + Chief Reviewer | `full` | Chief Reviewer, `FINAL_APPROVED` |
  | Reviewer only | `reviewer` | Reviewer, `FINAL_APPROVED` |
  | Chief Reviewer only | `chief` | Chief Reviewer, `FINAL_APPROVED` |
  | none | `self` | Implementer self-check, `SELF_VERIFIED` |

## Requirements

The managed Pod uses the tools below. For an individual skill, see [Standalone roles](#standalone-roles).

- **[Orca](https://www.onorca.dev)** with its `orca` command on `PATH` to launch sessions and deliver handoffs.
- **The `orca-cli` skill**, which Orca can install for you: `orca skills install --skill orca-cli`. Check it with
  `orca skills installed`. Without the skill a run does not stop; the roles fall back to `orca --help`.
- **Node.js 24 or newer** for the skills' scripts (built-ins only, no `npm install`), and `bash` for the small
  shell scripts that create links.
- **git** for the installer: `npx skills` downloads this repository with it, and test mode keeps its sandbox in a
  Git repository. Your project does not have to be one. Without Git the config and the reports live in the project
  folder, and the review reads the changed files from the Implementer's list instead of a diff, so a change outside
  that list goes unseen. orca-pod never runs `git init` in your project.
- **The superpowers skills**, a separate set of planning skills: `using-superpowers`, `brainstorming` and
  `writing-plans`. The Planner uses them without exception, so install them for every agent that will run a Planner.
- **At least one agent CLI** from the list below (the program you run in a terminal). Each role can use a different
  agent, for example a Claude Code Planner with a Codex Implementer.

Optional: **the `plan-blitz` skill** from this repository, installed by the command below. Before each approval the
Planner walks you through the spec and the plan with it; without it the Planner warns you in one line and asks you to
approve them in plain text.

Per agent:

| Agent | What it needs |
| --- | --- |
| Claude Code | `claude` on `PATH` or in a usual install folder (`~/.local/bin`, `~/.claude/local`, Homebrew, nvm and others). The helper agents from `skills/orca-pod/agents/claude/` are linked into `~/.claude/agents/` by `orca-pod-setup`. |
| Codex | `codex` on `PATH` or in a usual install folder. The `orca_*` helpers are registered for terminal role sessions; chat helper policy is instruction-only. For direct launches inside a sandbox, setup offers the rule `prefix_rule(pattern=["orca"], decision="allow")` in `~/.codex/rules/default.rules`. Coordinator requests Full Access for terminals. Terminal Planner uses the verified Plan-mode and document-save controls described below; chat uses Orca permissions and file tools. |
| Pi | Requires the `pi-task` question package alongside the Lens diagnostics and pi-subagents capabilities. The install command and setup bootstrap install `npm:pi-task` when absent. Native `subagent` integration was tested with Pi 1.4.0 and pi-subagents 0.81.0 and 0.88.1 using a local model server. Foreground helpers use the parent model registry; background helpers run in an isolated process without ambient diagnostic extensions, so incompatible provider routes run inline. Native status snapshots limit one parallel workflow to 8 children and may halt delegation after 20 recorded runs when history is truncated. Independent parent work can continue, but all children must finish before review or handoff. Shared-folder write boundaries are instructional, not technical locks. |
| Qoder | `qodercli` on `PATH` or in a usual install folder; use `provider: qoder` in YAML. Models come from `qodercli --list-models`; thinking is one of `none`, `low`, `medium`, `high`, `xhigh`, `max` and is passed as `--reasoning-effort`. Terminal roles always request YOLO (`--dangerously-skip-permissions`); chats use Orca permissions. Selected helper definitions are registered for the session. |
| OMP | `omp` on `PATH` or in a usual install folder; use `provider: omp`. Models and supported thinking levels come from `omp models --json`. Setup links bundled agents; session policy controls native delegation. |

Setup also offers an installed Qoder or OMP when its catalog is incomplete, with an **Enter model ID** option
where capabilities permit it. See [verified versions and limitations](docs/compatibility/2026-11-11-provider-capabilities.md).

orca-pod does not resume an interrupted run. If a run dies, start a new one: a new run is a new invocation
of the skill.

## Install

```bash
npx skills add Salesao/orca-pod -g -y -s orca-pod orca-pod-setup plan-blitz orca-pod-memory orca-pod-memory-migrate orca-pod-memory-maintenance orca-pod-form -a claude-code codex pi qoder && node "$HOME/.agents/skills/orca-pod-setup/scripts/ensure-pi-task.mjs"
```

This installs the seven skills for Claude Code, Codex, Pi and Qoder, globally and without prompts. If setup was already completed, rerun this install command to update the skills; it does not rerun the project's setup. Both skills of
the pipeline are required: `orca-pod-setup` looks for `orca-pod` next to itself and refuses to start without it,
and `orca-pod` calls `orca-pod-setup` when a project has no config. `plan-blitz` is optional: without it the
Planner warns you in one line and asks you to approve the spec and the plan in plain text.

The second part of the command checks Pi and installs its required `npm:pi-task` question package if needed.
It skips machines without Pi, preserves an existing working version/source and verifies installation before
reporting success. If installation fails, fix the reported error and rerun the command. Run `/reload` in an
existing Pi session after a new installation. First-time `orca-pod-setup` also runs this check for older skill installs.

The Coordinator can run in Claude Code, Codex or Pi and launch roles in all five installed providers, including
Qoder and OMP. The `orca-pod-form` skill also runs in Qoder and OMP. Authenticate each selected CLI before launching roles; catalog discovery checks model metadata.

What it does: a global install (`-g`) puts the skill folders in `~/.agents/skills/` (`orca-pod`, `orca-pod-setup`,
`plan-blitz`, `orca-pod-memory`, `orca-pod-memory-migrate`, `orca-pod-memory-maintenance`, `orca-pod-form`), which Codex and Pi read directly, and links them for Claude Code, for example
`~/.claude/skills/orca-pod -> ../../.agents/skills/orca-pod`. Pi packages are managed through Pi's own installer.

Alternative: install into every agent the `skills` CLI supports.

```bash
npx skills add Salesao/orca-pod -g --all && node "$HOME/.agents/skills/orca-pod-setup/scripts/ensure-pi-task.mjs"
```

`--all` means every skill for every supported agent (about 79 today), so it creates `orca-pod` and
other skill links in each agent's skills folder, including the four standalone roles. It also
reports a few agents without global-install support as failed; ignore those lines.

`npx skills add Salesao/orca-pod --list` shows what is in the repository without installing anything. Start a new
agent session after installing (in Pi, `/reload`) so the skills are picked up. In an already open Qoder session, use `/skills reload`.

OMP reads `~/.omp/agent/skills/`. After the install above, add the form skill there without replacing an existing path:

```bash
OMP_SKILLS="$HOME/.omp/agent/skills"
OMP_FORM="$OMP_SKILLS/orca-pod-form"
if [ -f "$HOME/.agents/skills/orca-pod-form/SKILL.md" ] && [ ! -e "$OMP_FORM" ] && [ ! -L "$OMP_FORM" ]; then
  mkdir -p "$OMP_SKILLS"
  ln -s "$HOME/.agents/skills/orca-pod-form" "$OMP_FORM"
else
  printf '%s\n' 'Source missing or OMP path already exists; no change.'
fi
```

For standalone project memory in OMP, link the memory skills as well. Keep the sibling `orca-pod` installation in `~/.agents/skills/` for the shared service scripts. Start a new OMP session. Linking a skill leaves all existing memories in place.

```bash
OMP_SKILLS="$HOME/.omp/agent/skills"
for name in orca-pod-memory orca-pod-memory-migrate orca-pod-memory-maintenance; do
  source_dir="$HOME/.agents/skills/$name"
  if [ -f "$source_dir/SKILL.md" ] && [ ! -e "$OMP_SKILLS/$name" ] && [ ! -L "$OMP_SKILLS/$name" ]; then
    mkdir -p "$OMP_SKILLS" && ln -s "$source_dir" "$OMP_SKILLS/$name"
  fi
done
```

## Pi question window

**pi-task** is a standalone Pi package that provides the **`pi_task`** question tool. It is a required dependency
for Pi setup and is installed by the combined command above. For manual installation or use without orca-pod:

```bash
pi install npm:pi-task
```

Reload extensions or restart Pi after installing. The setup extension provides `orca_pod_setup` for the browser
form; `pi-task` owns the question window used by plan-blitz. Both packages remain independent.
Use the arrow keys and Enter to choose an option, **Type something.** for a free answer, and tabs plus
**Submit** for several questions. Esc cancels the question window after leaving an active text editor.
If `pi_task` stays unavailable after reload, inspect disabled package resources with `pi config`. Report a
failed required installation explicitly. Legacy `orca_pod_ask` and numbered text remain runtime fallbacks for
an unavailable question window or an explicit user choice.

## First run

Open your project in the agent and run the setup skill. It writes `.orca-pod/orca-pod.yaml` through a browser form.

| Agent | Command |
| --- | --- |
| Claude Code | `/orca-pod-setup` |
| Codex | `$orca-pod-setup` |
| Pi | `/skill:orca-pod-setup` |

You can also skip this step: `/orca-pod` starts the setup itself when the project has no config.

The skill links the helper agents and opens the form, a local page (its address is also printed as `FORM URL:`, so
you can open it by hand if the browser does not). When you press **Generate YAML**, the agent validates the file,
saves it, checks every profile and offers the Codex rule when a Codex role needs it. In the form:

1. **Create up to five profiles.** One is enough to start; add a cheap or thorough alternative later. Adding a
   profile copies the current one. With several profiles, the Coordinator asks which to use at each run.
2. **Pick the default agent** (Claude Code, Codex, Pi, Qoder or OMP). Only agents whose CLI is found on this machine are offered.
   Each role can override it.
3. **Planner and Implementer are required.** Add **Reviewer** and/or **Chief Reviewer** if you want independent
   review. Without them the Implementer checks itself with static analysis and ends `SELF_VERIFIED`.
4. **Choose a model and a thinking level per role** from the real catalogs. A stronger model for the Planner (and the
   Chief Reviewer) and a faster one for the Implementer is a common split.
5. **Choose helpers per role.** Turn on `use_subagents` for the Implementer and any other role that should delegate;
   new roles start with it off. Select up to three presets and add as many custom helpers as you need. With the
   switch off, the role works inline. **Concurrent subagents** is a separate setting: 6 by default, 1–100.
   See [Helpers](#helpers).
6. **Review the access policy.** Coordinator launches request the supported YOLO mode for terminal roles; chats use Orca permissions; **Full access** controls
   direct launches outside the Coordinator. See [Full access](#full-access).
7. Choose **Basic** or **Local AI** in [Project memory](#project-memory). This choice covers all role profiles in the worktree.
8. Press **Generate YAML**. The form hands the result to the agent, which validates and saves the file. The skill
   then adds `.orca-pod/` to your `.gitignore` if the project already has one (it never creates one).

## Project memory

A new project starts with **Basic** in `orca-pod-setup`. It searches identifiers, aliases,
typed values and text with built-in SQLite FTS5. Basic needs no model, Python or network.
For **Local AI**, choose Automatic, CPU, a listed Windows DirectML adapter or Apple Core ML.
The first Local AI setup downloads multilingual E5-small ONNX Q8 (about 135 MB)
and the runtime to `~/.orca-pod/models-v1/`. The optional `ORCA_MODEL_HOME` setting moves
only these shared assets. Automatic compares device speed locally. The form labels
the separate search-quality figures as measurements of v1.5.0.

One local service manages `~/.orca-pod/projects/<project-id>/memory.sqlite` across linked
worktrees. Independent clones have separate knowledge. The selected mode and resource
limits can differ by worktree. `orca-pod-form` edits only YAML. Full setup offers three
independent groups, each with a Custom option and explicit units.

| Group | Presets | What changes |
| --- | --- | --- |
| Context | Minimal, Balanced, Extended | Response, agent and task token budgets |
| Resources | Eco, Balanced, Performance | E5 memory, idle time, queue, scan and cache limits |
| Maintenance | Light, Balanced, Deep | Work performed on manual invocation |

Run these commands from the worktree root after a global install.

```bash
POD="$HOME/.agents/skills/orca-pod"
node "$POD/scripts/memory.mjs" probe
node "$POD/scripts/memory-query.mjs" status
node "$POD/scripts/memory-query.mjs" context
node "$POD/scripts/memory-query.mjs" search "requestTimeout" --explain
```

Check `migrationRequired` before using a legacy project. Invoke
`$orca-pod-memory-migrate` manually outside review. Inspect the preview, source
mappings and backup. After verified transfer the migrator removes the listed old
memory files. It preserves unrelated files and reports conflicts in `AGENTS.md`.
Never point an old writer at a transferred project.

As of 1.6.1 the preview lists missing files cited by old tasks in
`trees[].missingSources`. Transfer preserves task history and marks affected
claims `SOURCE_MISSING` and `NEEDS_REVIEW`. Unreadable files, unsafe paths and
broken records still require attention before transfer. Existing 1.6.0
SQLite projects do not need another migration.

After migration you can request a separate check of the missing references.

> `$orca-pod-memory-maintenance` Check missing legacy references with `Balanced`
> and `missingSourcesOnly`. Follow all pages, check Git rename candidates and
> report unresolved claims. Do not delete records or automatically accept changes.

After registration, `status` shows the effective mode and profiles in `result.setting` and
`result.profiles`. Compare `result.projectDefault` with `result.worktreeOverride`.
A null override means the tree inherits the project defaults. `result.wiki` points to
the Markdown directory. Check the evidence and any
disputes before relying on an answer. Edit the Wiki to propose a change and run
`$orca-pod-memory-maintenance` for a manual pass. Removing a paragraph only
changes the view. Reviewers contribute through the service outside the frozen
review snapshot. Only Planner can request explicit confirmation of intent.

Backups live in `~/.orca-pod/backups/` on the same machine. To restore a verified
point, follow the [memory guide](skills/orca-pod-memory/README.md) and use
`memory.mjs restore --interactive` with its backup ID. If the deletion registry
cannot be verified, keep reconstructed candidates isolated until explicit selection.

## Helpers

Each role has its own helper selection:

| Setting | Limit |
| --- | --- |
| Preset specializations | Up to 3 per role |
| Custom helpers | No selection count limit |
| Concurrent helper instances | `max_subagents`: 6 by default, 1–100 per role |

The preset catalogs are:

| Role | Defaults when no explicit helper selection is saved |
| --- | --- |
| Planner | `scout`, `researcher`, `oracle` |
| Implementer | `worker`, `scout`, `verifier` (`verifier` only in `self` mode) |
| Reviewer | `reviewer`, `scout` |
| Chief Reviewer | `reviewer`, `evidence-auditor`, `scout` |

To define your own helper in the setup form:

1. Click **Add custom helper** in the role's card. The button stays available after all three presets are selected.
2. Enter a unique name within that role, a one-line **Role description** and multiline **Instructions**.
3. Choose its model and thinking, or `inherit` to use that role's settings, then generate and save the YAML.

The definition stays in the project's config and survives reopening the form, copying a profile and switching
delegation off. It is registered for the launched session in any of the five providers; no separate agent file
is required. Planning and review helpers receive read-only tools, and helpers cannot delegate further.

To connect an installed native helper by name, turn off **Define the helper's role in this form**. Installed
custom names and names with their own description/instructions do not consume preset slots. An explicit
selection replaces the defaults. When delegation is disabled or a helper is incompatible, the main role does
the work inline; the launcher reports when the host can enforce a restriction only through instructions.

## Running a task

| Agent | Command |
| --- | --- |
| Claude Code | `/orca-pod <task description or RAF path>` |
| Codex | `$orca-pod <task description or RAF path>` |
| Pi | `/skill:orca-pod <task description or RAF path>` |

```
/orca-pod Add CSV export to the reports page
/orca-pod docs/tasks/csv-export.md
```

The input is a path to a RAF task file (your raw spec in your own words; a path takes priority) or a plain text
description. What happens next:

1. The Coordinator checks the config, asks which profile to use (only if there are several) and which extra skills
   each role should use, opens a terminal for each configured role, sends the task to the Planner and exits.
2. Switch to the Planner session in Orca. The Planner researches the code, writes the spec and the plan, and before each
   approval runs a [plan blitz](#plan-blitz): short rounds of multiple-choice questions. Answer them there.
3. After approval the Implementer takes over, runs the waves, and sends stages to review. The run ends with a final
   status: `FINAL_APPROVED`, `SELF_VERIFIED`, `COMPLETED_UNVERIFIED` or `BLOCKED` (the review did not converge; you decide).
4. Review and self-check reports are written to `<project root>/.orca-pod/reports/<planVersion>/`.

The skill never creates worktrees, and git writes (commit, push, stash, reset, branch) happen only with your
separate permission.

## Plan blitz

A spec or a plan is long and dense. Before you approve one, the Planner walks you through it with the
`plan-blitz` skill: a short overview of what will happen first (for a plan, with a map of its tasks), then questions
only where there is a real choice. Each question comes with a card: the situation, the proposal, what it costs and,
when there is one, the real alternative. The first option is the proposal, marked "(proposed)", and each option says
what happens and what it costs. A question you have answered is not asked again unless a later answer changes what
it says; your changes are written into the document, and the next round asks only about
what is still open, new or changed. The last step is the approval itself: before it the Planner lists the decisions it
made without asking, and the approval offers Approve, Read it in full first and, if there were questions, Back to a
question.

The blitz starts with a line that gives the document's path, so you can open it and check any card against it, and
the path comes back at the approval. After each round the document gets a line in its blitz log, so you can see
which version each round asked about. When there is no real choice, the blitz says so in one line before the
approval.

Questions are grounded in the current document and the decisions already recorded from you. Each decision has
a stable identifier; accepted answers remain in the document's decision log. A later revision asks about changed
or unresolved decisions rather than repeating the whole blitz.

You can also run `plan-blitz` yourself on any spec or plan, for example after superpowers brainstorming or
writing-plans:

| Agent | Command |
| --- | --- |
| Claude Code | `/plan-blitz <path to the spec or plan>` |
| Codex | `$plan-blitz <path>` |
| Pi | `/skill:plan-blitz <path>` |

The questions appear in each agent's own question window:

| Agent | Question window | Notes |
| --- | --- | --- |
| Claude Code | `AskUserQuestion` | Built in. |
| Codex | `request_user_input` in Plan, `request_user_input_async` outside Plan | Terminal Planner enters verified Plan before its first task. Chat Planner uses its available tools and permissions. |
| Pi | `pi_task` | Required standalone pi-task dependency, installed during setup; legacy `orca_pod_ask` or text are runtime fallbacks. |
| Qoder | `AskUserQuestion` | Native window when exposed. |
| OMP | `ask` | Native window in interactive sessions. |

For Codex in a terminal, the Planner enters real Plan mode before receiving its task. Document saves briefly switch the same
session to Default, save and verify the named files, and verify the return to Plan before continuing. Folder or
planning-hook trust may require an answer in that role's terminal. If these controls cannot be verified, the
handoff is blocked. See [provider compatibility](docs/compatibility/2026-11-11-provider-capabilities.md).

Only when no permitted question window is available, or you explicitly choose text, the blitz asks in numbered text. Details: [skills/plan-blitz/README.md](skills/plan-blitz/README.md) and [SKILL.md](skills/plan-blitz/SKILL.md).

## Test mode

Try the whole flow on a built-in demo task before pointing it at real work:

```
/orca-pod test                run the demo task in the sandbox ~/orca-pod-test (your project is not touched)
/orca-pod test check          check the result: PASS / WARN / FAIL per module and per criterion
/orca-pod test reset          reset the sandbox
```

Use `$orca-pod test` in Codex and `/skill:orca-pod test` in Pi. If the run used a profile other than the default,
add `--profile <name>` to `test check`. The only git write is the baseline commit inside the sandbox. The expected
course of a test run is in [skills/orca-pod/assets/test/EXPECTED.md](skills/orca-pod/assets/test/EXPECTED.md). In
Codex the sandbox lies outside the working folder, so Codex asks for elevated permission to write there, or you
can start Codex with `--add-dir ~/orca-pod-test`.

## Language

The `language` field at the root of `orca-pod.yaml` sets the language the roles use with you: terminal messages,
the spec and plan, the prose of reports, the final report.

- `auto` (the default) is the language of your own text: the task description, a task file you wrote, and your other
  messages in the session, such as the answer to the profile question. The demo task of `/orca-pod test` is not
  your text, so your own messages decide there too. Only when you have written nothing at all, for example a bare
  `/orca-pod test`, it is English.
- An explicit tag such as `en`, `ru` or `pt-BR` wins over `auto`, even if you write in another language.

The protocol stays English whatever you choose: the `ROLE:` and `LANGUAGE:` prompt lines, tokens such as
`REVIEW_REQUEST` and `APPROVED`, and report labels such as `Verdict:`. The setup form itself is bilingual
(English and Russian) with an EN/RU switch.

## Full access

> [!WARNING]
> Coordinator launches terminal roles with the provider's supported YOLO option. Chats use Orca permissions, which can be checked in the chat or in Settings → Agents; the launcher cannot set them per launch. These
> sessions can perform edits and commands without the usual approval prompts.

Codex uses `--dangerously-bypass-approvals-and-sandbox`, Claude Code uses
`--dangerously-skip-permissions`, and OMP uses `--approval-mode=yolo`.
Qoder terminal roles always use `--dangerously-skip-permissions`;
`full_access` does not turn that off. Pi uses the current host permissions.
The profile's `full_access` setting controls direct launches of the other
providers. The Coordinator reports the effective access of each
role. The first workspace trust prompt or Codex planning-hook trust prompt may
still require an answer in the role's terminal. [Troubleshooting](#troubleshooting).

## Configuration

One file per repository: `<main checkout>/.orca-pod/orca-pod.yaml`. A linked worktree may have its own file in its
own `.orca-pod/`, and that one wins. Outside Git the file is `<project folder>/.orca-pod/orca-pod.yaml`: the folder
where you start the agent, or its nearest parent that already has `.orca-pod/`. The folder is added to `.gitignore` when the project has one (setup never
creates a `.gitignore`); without one, add `.orca-pod/` yourself before committing. The old layouts,
the `.orca-pipeline/` directory (with `orca-pipeline.yaml` and `reports/`) and `orca-pipeline.yaml` in the project
root, are migrated into `.orca-pod/` automatically, and each moved path is reported to you.

Edit it with `orca-pod-setup`, or use `orca-pod-form` after full setup to reopen only the form. A hand-written file is validated strictly (an unknown key stops the run before any
terminal exists). A minimal example:

```yaml
active_profile: default
language: auto

profiles:
  default:
    default_provider: claude-code
    max_subagents: 6
    roles:
      planner:
        model: opus
        thinking: high
        use_subagents: true
        subagents:
          scout:
            model: inherit
            thinking: low
      implementer:
        model: sonnet
        thinking: medium
        use_subagents: true
        subagents:
          worker:
            model: inherit
            thinking: inherit
          orders-expert:
            model: inherit
            thinking: inherit
            description: "Implement order rules"
            instructions: "Implement the assigned order rules.\nReport changed files and targeted checks."
      reviewer:
        model: opus
        thinking: high
```

| Key | Meaning |
| --- | --- |
| `active_profile` | The default profile, offered first at launch. |
| `default_provider` | The agent (the config calls it a provider). At the top of the file: the fallback for profiles that name none. In a profile: the agent for roles without a `provider`. One of `pi`, `claude-code`, `codex`, `qoder`, `omp`. |
| `language` | `auto` (default) or a language tag such as `en`, `ru`, `pt-BR`. |
| `profiles` | One to five named profiles, each with its own roles, models and limits. |
| `max_subagents` | Per profile: how many subagents one role runs at once, an integer 1–100, default 6. |
| `full_access` | Per profile: see the warning above; `false` if absent. |
| `roles` | `planner` and `implementer` are required; `reviewer` and `chief_reviewer` are optional and select the review mode. |
| `provider`, `model`, `thinking` | Per role: the agent, a model that agent knows, and a thinking level it supports. |
| `use_subagents`, `subagents` | Per role: delegate (`true`) or work inline (`false`); choose up to three preset specializations and any number of custom helpers. Each helper has model/thinking; `inherit` takes the parent role's value. |
| `description`, `instructions` | Per custom helper: a one-line role description and multiline instructions, required together. The form saves line breaks as `\n` inside a quoted YAML string. Omit both to use an installed native definition. |

Helper names use lowercase letters, digits and hyphens, start with a letter, and are unique within a role. When an old
config has more than five profiles, setup/preflight keeps the active profile and the first four others and
saves the complete original as `orca-pod.yaml.backup-<unique-id>`. Restore choices from that backup before saving
a different set of up to five profiles; cancelling the form does not undo a completed migration.

Every field is described in [skills/orca-pod-setup/references/settings.md](skills/orca-pod-setup/references/settings.md).
To check a config without starting anything, run this from the project root:

```bash
node ~/.agents/skills/orca-pod/scripts/launch-provider.mjs --profiles
```

To see the effective access and helper preflight for the active profile, use the same script with `--roles --resolve --coordinator`. Add `--profile <name>` to inspect another profile.

## Troubleshooting

- **A role terminal exited during review.** Recover the role by run ID and role name. The Coordinator passes the snapshot and report paths to the replacement and checks which requests still need delivery. [Terminal recovery](skills/orca-pod/references/terminal-lifecycle.md)
- **A role terminal is stuck on a trust question.** Codex, Claude Code and Qoder can ask whether to trust a folder the first
  time a role starts in it, and Codex asks even with `full_access`. The Coordinator reports the blocked terminal;
  answer the question in that role's terminal and the run continues.
- **Claude Code shows a "Bypass Permissions" confirmation.** Coordinator launches request this mode. Answer in
  the role's terminal. For a direct launch, `full_access: false` uses the host's normal access policy.
- **Codex fails with `runtime_access_denied` when a role runs `orca`.** The Codex rule is missing. Run
  `orca-pod-setup` again and answer yes to the rule, or add `prefix_rule(pattern=["orca"], decision="allow")` to
  `~/.codex/rules/default.rules` yourself, or approve the elevated-privilege retry Codex asks for. Do not work
  around the sandbox in any other way.
- **`orca-pod skill not found`.** Only one of the two skills is installed. Install both (see Install).
- **The setup form offers no models for an agent.** Each `CATALOG` line of the setup names the reason. `not found`:
  install the agent's CLI or put its folder on `PATH`; setup also looks in the usual install folders, and
  `ORCA_POD_BIN_DIRS` replaces that list. `no write access (sandbox?)`: in Codex, run the setup again and allow the
  elevated permissions it asks for; Pi writes lock files in `~/.pi/agent` even to list its models.
- **Pi says `Cannot find module '@earendil-works/pi-ai'`.** The extension of orca-pod 0.1.0 needed Pi 0.74 or
  newer. Install the skills again (see Install) and run `/reload` in Pi, or update Pi with `pi update --self`.
- **`PIPELINE CONFIG REJECTED`.** The message names the file and the exact field. Fix it with `orca-pod-setup`.
- **Pi does not show `pi_task`.** Rerun `orca-pod-setup` or `pi install npm:pi-task`, then `/reload`. If already installed, check package resources with `pi config` instead of adding a duplicate source.
- **Many `tsserver` processes in Pi.** Each helper that loads your Pi extensions starts its own pi-lens `tsserver`.
  Run `orca-pod-setup` again so it links the `orca-*` helpers (look for `LINK` lines); a `SKIP` means a file with
  that name already exists in `~/.pi/agent/agents/`.
- **Two `subagent` tools in Pi.** Remove `pi-interactive-subagents`; keep `npm:pi-subagents` 0.81.0.
- **A run was interrupted.** Start a new invocation; runs are not resumed.

## Uninstall

To remove one standalone role, name that skill. For example, the command below removes Reviewer. Other installed roles still need the shared `orca-pod` files.

```bash
npx skills remove pod-reviewer -g -y
```

To remove the seven managed Pod skills, use the following command.

```bash
npx skills remove orca-pod orca-pod-setup plan-blitz orca-pod-memory orca-pod-memory-migrate orca-pod-memory-maintenance orca-pod-form -g -y
```

This removes the seven skills and their links in every agent's folder, including after a `--all` install. If you
cannot run the CLI, delete the links by hand: list them first, then delete exactly those.

```bash
# 1. list the links (nothing is deleted)
find "$HOME" -maxdepth 5 -type l \( -name 'orca-pod*' -o -name plan-blitz \) \( -lname '*/.agents/skills/orca-pod*' -o -lname '*/.agents/skills/plan-blitz' \) -print
# 2. after checking the list, delete them
find "$HOME" -maxdepth 5 -type l \( -name 'orca-pod*' -o -name plan-blitz \) \( -lname '*/.agents/skills/orca-pod*' -o -lname '*/.agents/skills/plan-blitz' \) -delete
# 3. delete the skill folders
rm -r ~/.agents/skills/orca-pod ~/.agents/skills/orca-pod-setup ~/.agents/skills/orca-pod-memory ~/.agents/skills/orca-pod-memory-migrate ~/.agents/skills/orca-pod-memory-maintenance ~/.agents/skills/orca-pod-form ~/.agents/skills/plan-blitz
```

Setup also created links to the helper agents and to the Pi extension, and `npx skills remove` does not touch
them. Remove them the same way (errors about a missing folder are harmless):

```bash
find ~/.claude/agents ~/.pi/agent/agents -maxdepth 1 -type l -lname '*/skills/orca-pod/agents/*' -print
find ~/.claude/agents ~/.pi/agent/agents -maxdepth 1 -type l -lname '*/skills/orca-pod/agents/*' -delete
[ ! -d ~/.omp/agent/agents ] || find ~/.omp/agent/agents -maxdepth 1 -type l -lname '*/skills/orca-pod/agents/*' -print
[ ! -d ~/.omp/agent/agents ] || find ~/.omp/agent/agents -maxdepth 1 -type l -lname '*/skills/orca-pod/agents/*' -delete
[ -L ~/.pi/agent/extensions/orca-pod-setup ] && rm ~/.pi/agent/extensions/orca-pod-setup
```

If you removed an older version of the skills and some helper links now dangle, rerun `orca-pod-setup`: its
link script (`link-agents.sh`) prints `RELINK` and points each dangling helper link at the current skill. A helper
link that still works (another installed version uses it) is left alone and shown as `SKIP`.

Uninstalling the skills leaves the project's `.orca-pod/` folder, including configuration,
reports and any legacy memory. Back it up before deleting it. Project memory and the Wiki
remain in `~/.orca-pod/projects/`. Backups, project registrations and deletion records
remain in `~/.orca-pod/backups/`, `~/.orca-pod/registry/` and `~/.orca-pod/deletions/`.
Keep these directories together for recovery. To erase a specific fact from managed
copies, follow the [memory guide](skills/orca-pod-memory/README.md) before uninstalling.
The shared model and the Codex rule in `~/.codex/rules/default.rules` also remain.

The standalone pi-task package is managed separately through Pi's package commands.

## More documentation

- [skills/orca-pod/README.md](skills/orca-pod/README.md) and [SKILL.md](skills/orca-pod/SKILL.md): the pipeline, its
  roles, review modes and the full workflow.
- [skills/orca-pod-setup/README.md](skills/orca-pod-setup/README.md) and [SKILL.md](skills/orca-pod-setup/SKILL.md):
  the setup form and what it writes.
- [skills/orca-pod-form/README.md](skills/orca-pod-form/README.md) and [SKILL.md](skills/orca-pod-form/SKILL.md):
  reopen only the configuration form in an initialized project.
- [skills/plan-blitz/README.md](skills/plan-blitz/README.md) and [SKILL.md](skills/plan-blitz/SKILL.md): the rounds
  of questions before an approval.

## Development

Run `npm test` with Node.js 24 LTS or newer. CI uses Node.js 24.
The default suite needs no model download. Set `ORCA_TEST_E5_HOME` to an isolated
absolute path containing verified weights and runtime to exercise real E5 tests.

## License

MIT, see [LICENSE](LICENSE).

### Chats and terminals

The setup form has a default window selector per profile and a per-role override.
`default_surface: terminal|chat` defaults to `terminal` for existing configs;
`roles.<role>.surface` overrides it. Mixed pipelines use the same handoff contracts.
Chats receive messages through their `orca_session_id:` mailbox, terminals through
`term_` handles. The launcher reports chat access as `host-default` and helper
policy as instruction-only: terminal YOLO flags and Stop hooks do not apply to chats.
Chat Planners save documents with file tools and request approval in the chat.
