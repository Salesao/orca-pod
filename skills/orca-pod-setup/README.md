<p align="right"><b>English</b> · <a href="README.ru.md">Русский</a></p>

<h1 align="center"><img src="../../assets/skill-orca-pod-setup.svg" alt="orca-pod-setup"></h1>

This skill creates and changes `.orca-pod/orca-pod.yaml`, the settings file that [orca-pod](../orca-pod/README.md) reads before every run. The file holds profiles: named sets of settings. For each role of orca-pod, a profile says which agent (Pi, Claude Code or Codex), model and thinking level the role uses, which helper subagents it can start and how many subagents it runs at once. There is one file per Git repository, in the main checkout (a linked worktree may have its own); a project without Git gets one in its folder. The `.orca-pod/` folder is added to `.gitignore` when the project has one, see step 7; without a `.gitignore`, add it yourself so that the file does not go into git. The old `.orca-pipeline/` (with `orca-pipeline.yaml` and `reports/`) and the `orca-pipeline.yaml` from the project root are moved into `.orca-pod/` automatically.

| Agent | Command |
| --- | --- |
| Claude Code | `/orca-pod-setup` |
| Codex | `$orca-pod-setup` |
| Pi | `/skill:orca-pod-setup` |

Usually the skill is not invoked directly. `orca-pod` invokes it itself if the project has no configuration file.

For the overview, installation and requirements of the whole project, see the [repository README](../../README.md). This file only describes the setup skill.

## Why it is needed

`orca-pod` will not start without `orca-pod.yaml`, and it checks the file strictly. An unknown key, a thinking level that is not supported for the provider, or a wrong helper value stops the launch before any terminal is created. Writing such a file by hand is inconvenient, because:

- each provider has its own set of models and thinking levels;
- for Claude Code subagents a full model id cannot be set, only an alias (`opus`, `sonnet`, `haiku`, `fable`) or `inherit`;
- a helper takes its model or thinking level from its parent role only when the file says `inherit` for it;
- the helper agents must be linked into each agent's folder (`~/.claude/agents/`, `~/.pi/agent/agents/`); `link-agents.sh` does that.

The skill solves this with a visual form in the browser. The form takes the models from each agent's real catalog, validates the fields before saving, and you never edit the YAML by hand.

## What it does

1. Determines the project folder: the root of the Git repository, or, outside Git, the folder where you start the agent (or its nearest parent that already has `.orca-pod/`). Does not create a repository.
2. Connects the components that do not lie in the skill's folder. Both scripts are idempotent; they do not replace existing regular files or other people's live links and write `SKIP` instead; `link-agents.sh` replaces a dangling link (`RELINK`).
   - `orca-pod/scripts/link-agents.sh` links the helper agents to the Claude Code and Pi directories. A dangling link left by a removed skill version is replaced with ours (`RELINK`); a live link into another installed version stays (`SKIP`).
   - `scripts/link-pi-extension.sh` points `~/.pi/agent/extensions/orca-pod-setup` at the `pi-extension/` of this skill. When Pi is not installed (no `pi` in `PATH` and no `~/.pi/agent`) it does nothing. The extension works with Pi before and after its 0.74 package rename (`@mariozechner/*` → `@earendil-works/*`). Setup runs `scripts/ensure-pi-task.mjs` to install the required published question package with `pi install npm:pi-task` when absent. It preserves a working npm, pinned, Git or local installation, verifies the files and reports installation errors. Reload Pi after a new installation.
3. Ensures graphify is available and checks an existing readable graph or builds the initial structural graph with `scripts/ensure-graphify.mjs`; failure stops setup.
4. Opens the setup form.
   - In Pi it is the `orca_pod_setup` tool; it opens the form in the browser.
   - In Claude Code (and Codex) it is `scripts/setup-form.mjs`, which also prints the form address as `FORM URL:` (open it by hand if the browser does not); Claude Code runs it in the background. Codex runs it as an ordinary command and waits for it, with elevated permissions (it asks you once): inside the Codex sandbox the form cannot open its local port and Pi cannot list its models.
5. Saves the whole `orca-pod.yaml` with all profiles, first checking for concurrent changes and showing "was → now"; it writes no secrets. It validates all profiles with `launch-provider.mjs --profiles` and reports their roles, review mode and subagent limit.
6. After a submitted and valid configuration, checks the sibling memory skill, initializes and lints `.orca-pod/memory/`, builds its search index and manages the project's `AGENTS.md` memory block. It then adds `.orca-pod/` to an existing `.gitignore` using `scripts/ensure-gitignore.sh` (skipped without Git; it never creates `.gitignore`). Cancellation or invalid profiles do not initialize memory.
7. Summarizes the configuration and the results of each mandatory setup step.

How the form is organised:

- **Profiles** are up to five tabs. Add profile copies the current one. `max_subagents` controls concurrent helpers (6 by default, range 1–100). `full_access` applies to direct launches.
- **Roles.** For each role of a profile you set the agent (default, Pi, Claude Code or Codex), the model, thinking, `use_subagents` and the set of helpers. The `reviewer` and `chief_reviewer` roles are optional: they are added and removed with buttons, and they appear in the file only when added.
- **Custom helpers.** “Add custom helper” opens fields for the name, role description and multiline instructions, plus model and thinking. The definition is saved in the project YAML and registered for the launched session in Pi, Claude Code, Codex, Qoder or OMP. No separate agent file is needed. Turn off “Define the helper’s role in this form” to select an installed native definition by name. Planning and review helpers receive read-only tools; helper delegation stays disabled. Custom helpers have no selection count cap; up to three preset specializations can be selected alongside them. Concurrency is configured separately.
- **Language.** The form is bilingual (English and Russian) with an EN/RU switch in the header; its language follows the `language` field of the config, or the browser language when it is `auto`. A language chosen with the EN/RU switch is remembered in this browser during the form session and takes precedence over both.
- **Done.** Press "Generate YAML": the form hands the result to the agent, which validates and saves the file (step 5).

## What it does not do

- Does not start roles, the agent CLIs or helper subagents.
- Does not check that you are logged in to an agent or that you can use a model. `--resolve` checks that the CLI is on PATH or in the usual install folders and, for Codex roles, that the model and thinking are in the Codex catalog.
- Does not choose additional skills for the roles. The Coordinator (the orca-pod session that starts a run) does that (`references/skill-selection.md`).
- Does not choose the profile for a run. The `orca-pod` Coordinator does that, and the choice is not written to the file.

## Requirements

- A project folder; Git is optional.
- The `orca-pod` skill installed next to this one: without it the setup stops with a message.
- For the form in Pi: the extension from the `pi-extension/` of this skill. It is connected by the script `scripts/link-pi-extension.sh` (the skill runs it itself at step 2). After it is connected, run `/reload` in Pi.
- For the model catalogs:
  - Pi: the command `pi --list-models`;
  - Claude Code: `claude` in `PATH`;
  - Codex: `codex` in `PATH` (`codex debug models`).
  An agent's CLI that is not in `PATH` is also looked for in the usual install folders (`~/.local/bin`, `~/.claude/local`, the folder of the running `node`, nvm, Volta, Bun, pnpm, Homebrew); `ORCA_POD_BIN_DIRS` replaces that list. If an agent is unavailable, it simply does not appear in the list, and its `CATALOG` line says why.
- Node.js for the form scripts and the catalogs.
- A browser for the form.

## File format

A minimal example. The full template is in [assets/orca-pod.yaml](../orca-pod/assets/orca-pod.yaml).

```yaml
active_profile: sol-quality

profiles:
  sol-quality:
    default_provider: pi
    max_subagents: 6
    roles:
      planner:
        model: openai-codex/gpt-5.6-sol
        thinking: xhigh
        use_subagents: true
        subagents:
          scout:
            model: inherit
            thinking: low
      implementer:
        model: zai/glm-5.3-flash
        thinking: high
        use_subagents: true
```

The model values are taken from the template; replace them with the ones available to you. There can be several profiles; `active_profile` is the default profile. A profile name is letters, digits, `.`, `_`, `-`, without spaces.

### Provider constraints

| | Pi | Claude Code | Codex |
| --- | --- | --- | --- |
| Model | from the list of `pi --list-models` | an alias (`opus`, `sonnet`, `haiku`, `fable`) or a specific version from the catalog | from `codex debug models` (those visible in Codex) |
| thinking | the levels that the model supports | `low`, `medium`, `high`, `xhigh`, `max` | the model's reasoning effort (for example `low`…`ultra`) |
| Helpers | any agent name in pi-subagents; `worker`, `reviewer`, `scout`, `oracle`, `evidence-auditor` run as the skill's `orca-*` agents | only an alias or `inherit` | any model of the Codex catalog or `inherit`; the `orca_*` agents are registered by the launcher |

Qoder models use the global `--reasoning-effort` levels `none`, `low`, `medium`, `high`, `xhigh`, `max`;
per-model support is not exposed. Qoder terminal roles always request YOLO. The form discovers
Pi, Claude Code, Codex, Qoder and OMP. An installed Qoder or OMP with an incomplete catalog can
accept a manual model ID.

## Manual check

```bash
node <skill-dir>/../orca-pod/scripts/launch-provider.mjs --profiles
node <skill-dir>/../orca-pod/scripts/launch-provider.mjs --roles --profile sol-quality
node <skill-dir>/../orca-pod/scripts/launch-provider.mjs --role planner --validate
node <skill-dir>/../orca-pod/scripts/launch-provider.mjs --role planner --resolve
```

- `--profiles` checks every profile and prints their list with a one-line summary.
- `--roles` checks a profile (`active_profile` by default, another one with `--profile <name>`) and prints the configured roles, `reviewMode` and `maxSubagents`.
- `--role <role> --validate` checks the schema of one role.
- `--role <role> --resolve` additionally checks that the CLI is on PATH or in the usual install folders and, for Codex roles, that the model and thinking are in the Codex catalog (an unavailable catalog adds an entry to the `warnings` array of the JSON output; the `PIPELINE CONFIG WARNING:` lines on stderr appear only when a role is launched). It does not check authorization or access to the model.

`--validate` and `--resolve` are not combined; `--profile` works with all the modes except `--profiles`.

## Layout

```
orca-pod-setup/
├── SKILL.md                              the setup workflow
├── references/
│   ├── settings.md                       the meaning of every field of orca-pod.yaml
│   └── discovery-and-recommendations.md  how to choose helpers and models
├── pi-extension/
│   ├── index.js                          the orca_pod_setup tool for Pi (opens the form)
└── scripts/
    ├── ensure-graphify.mjs               checks graphify and builds the structural map
    ├── ensure-project-instructions.mjs   manages the project memory block in AGENTS.md
    ├── ensure-gitignore.sh               adds .orca-pod/ to the project's .gitignore
    ├── link-pi-extension.sh              connects the extension to Pi
    ├── setup-memory.mjs                  applies the memory choice after the YAML is saved
    ├── setup-form.mjs                    starts the form for Claude Code and Codex
    ├── pipeline-skill.mjs                checks that orca-pod is installed next to it
    ├── pipeline-form.mjs                 the form server and the save validation
    ├── pipeline-form.test.mjs            tests of the form server (node --test)
    ├── i18n.test.mjs                     tests of the form's bilingualism: the EN/RU dictionary, language choice
    ├── catalogs.mjs                      the model catalogs of Pi, Claude Code and Codex
    ├── form/                             the form interface: index.html, form.css, form.js, i18n.mjs (EN/RU)
    └── vendor/bootstrap.min.css          a local copy of the form's styles
```

## Related documents

- [orca-pod](../orca-pod/README.md): the pipeline that reads this file.
- [SKILL.md](SKILL.md): the full setup workflow.
- [references/settings.md](references/settings.md): the description of all the configuration fields.

Coordinator requests supported YOLO for terminal roles; chats use Orca permissions. The `full_access` setting controls direct launches. The caps are five profiles and three preset specializations per role; custom helpers have no selection count cap. A complete backup is saved beside an upgraded YAML. The required `pi_task` window is installed by setup from `npm:pi-task`; use `pi install npm:pi-task` for manual recovery, then `/reload`.

### Chats and terminals

The setup form has a default window selector per profile and a per-role override.
`default_surface: terminal|chat` defaults to `terminal` for existing configs;
`roles.<role>.surface` overrides it. Mixed pipelines use the same handoff contracts.
Chats receive messages through their `orca_session_id:` mailbox, terminals through
`term_` handles. The launcher reports chat access as `host-default` and helper
policy as instruction-only: terminal YOLO flags and Stop hooks do not apply to chats.
Chat Planners save documents with file tools and request approval in the chat.

## Project memory

Run `orca-pod-setup`. Choose a search mode under **Project memory** between
Language and Profiles, then click **Generate YAML**.

- **Basic** is the default. Switching back removes the project's vectors.
  Other projects can still use the shared model.
- **Local AI** adds semantic and cross-language search. On first use the agent
  downloads E5-small (135 MB) and ONNX Runtime using npm and network access.
  Ollama is unnecessary. Subsequent setup runs reuse installed files and compatible vectors.

**Compute device** appears under Local AI. Automatic runs a short local E5 benchmark
after saving and reuses the result across projects. To override it, select CPU,
a listed DirectML GPU on Windows or Core ML on macOS. A provider change rebuilds
the project's vectors. A failed manual choice leaves the existing index in place.
Expand the comparison for measured search quality on the OrcaPod-Search test set.

All projects share `~/.orca-pod/models-v1/models/G_E5/` for the model and
`~/.orca-pod/models-v1/runtime/` for dependencies. Enabling Local AI in another
project verifies and reuses those files without downloading them again.
Each worktree has its own `.orca-pod/memory/.index/`. For a different shared
directory, set `ORCA_MODEL_HOME` to the same absolute path in every client.

The agent runs `setup-memory.mjs` after saving and validating the YAML.
Indexing is automatic. Running `setup-form.mjs` alone returns a form result
for the agent. The browser server does not save settings. The choice lives
outside YAML and covers all profiles for the current user and worktree.
The `orca-pod-form` editor only edits YAML. Cancelling leaves memory unchanged.

For an index upgrade without role configuration use `orca-pod-memory-migrate`.
The [memory guide](../orca-pod-memory/README.md) covers offline installation,
source verification, upgrades and rollback. During review keep memory, indexes,
caches and graphs read-only. In the pipeline Implementer owns the sync after
acceptance, subject to the applicable final verdict.
