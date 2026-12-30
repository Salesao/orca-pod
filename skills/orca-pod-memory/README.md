<p align="right"><b>English</b> · <a href="README.ru.md">Русский</a></p>

<h1 align="center"><img src="../../assets/skill-orca-pod-memory.svg" alt="orca-pod-memory"></h1>

Search your project's notes, decisions and review reports from its root. Start
with an exact symbol or a short question. Check the original lines before you
act. [Back to Orca Pod](../../README.md) · [Agent instructions](SKILL.md)

| Mode | Use it for | Dependencies |
| --- | --- | --- |
| `basic` (default) | Find sections, trace evidence and check replacements without downloading weights | Node.js 18+ |
| `local` (Local AI) | Search by meaning and across languages | E5-small, ONNX Q8, automatic or manual compute device |

Basic setup downloads no model. ReMe is used only for benchmarking. No
Ollama, API key, chat model or reasoning setting is required. Search and sync
use local data. Only explicit model or dependency installation needs internet
access. For an offline installation use the import instructions below.

## Start with Basic

Run `orca-pod-setup` for the full pipeline. Set `POD` to the actual installed
directory. Keep `orca-pod`, `orca-pod-memory` and `orca-pod-setup` from the
same revision side by side. These examples use a POSIX shell and a separate
project. To try the memory commands alone, create this disposable project.
It does not configure providers or build Graphify's separate code map.

```bash
POD="${POD:-$HOME/.agents/skills/orca-pod}"
SETUP="$POD/../orca-pod-setup"
DEMO="$(mktemp -d)" && cd "$DEMO" || exit 1
node "$POD/scripts/memory-init.mjs"
mkdir -p docs/superpowers/specs
printf '%s\n' '# Camera' '' 'Pin the camera socket to Wi-Fi. Use routeCloudOverCellular for sign-in.' > docs/superpowers/specs/camera.md
node "$POD/scripts/memory-lint.mjs"
node "$POD/scripts/memory-sync.mjs" --index-only
node "$SETUP/scripts/ensure-project-instructions.mjs"
```

In an existing, initialized project, use the same `POD` and `SETUP` paths.
New projects already use Basic. Skip the demo for existing projects.
A single search with `--mode basic` leaves your selection unchanged. During
review use only read commands, even when the data is stale.

## Verify a result

```bash
node "$POD/scripts/memory-query.mjs" context
node "$POD/scripts/memory-query.mjs" status
node "$POD/scripts/memory-query.mjs" search "routeCloudOverCellular" --limit 5 --explain
node "$POD/scripts/memory-query.mjs" search "camera Wi-Fi sign-in" --mode basic
node "$POD/scripts/memory-query.mjs" search "camera network" --history
SOURCE_ID="file:docs/superpowers/specs/camera.md"
node "$POD/scripts/memory-query.mjs" show "$SOURCE_ID" --offset 0
node "$POD/scripts/memory-query.mjs" links "$SOURCE_ID"
node "$POD/scripts/memory-query.mjs" topics
node "$POD/scripts/memory-query.mjs" recent --limit 5
```

If a large project index strains available RAM, try reducing the V8 young
generation semi-space size for one process with
`node --max-semi-space-size=8 "$POD/scripts/memory-query.mjs" search "camera network" --mode basic`.
This reduced peak RSS on two project copies under Node 24. It changes garbage
collection and does not cap total memory. Check latency on your own data.
Leave global `NODE_OPTIONS` unchanged.

Replace `SOURCE_ID` with the returned `file:` or `record:` ID. In the demo
the first hit for the symbol contains these fields.

```json
{
  "id": "file:docs/superpowers/specs/camera.md",
  "citation": {
    "start": 1, "end": 3, "section": ["Camera"], "stale": false,
    "quote": "# Camera\n\nPin the camera socket to Wi-Fi. Use routeCloudOverCellular for sign-in."
  }
}
```

Lines are one-based and inclusive. Here the implementation detail is on
line 3. A `show` offset counts characters. Compare `citation.quote` with the
original and inspect `additional` for other passages. Check `verification`,
`outcome`, verdict, platform, date, `supersedes` and `supersededBy`. Use
`--history` for earlier decisions. If sources disagree, cite both and check
the code or tests. Absence of hits is inconclusive. Retry with a narrower name
or a different phrase. Basic cannot guarantee a match across languages.

Basic ranks title, tags, summary and text with weighted BM25. Local AI combines
source ranks with reciprocal rank fusion. Each source gets one slot.
`--explain` shows lexical and vector contributions in `ranks`. The ranking
`score` is mode-specific. `exact` flags a phrase or identifier match.
Neither establishes whether a claim is true. Follow typed `links` paths in
either direction. The code map remains separate.

The `topics` view groups sourced facts under the first tag or title.
When the first tag is shared across subjects, distinct second tags
create subtopics. Platform and version tags describe the scope instead.
Each fact keeps its original IDs, fields and verification. For a setting such as
`timeout = 250 ms`, tag both records with `["network","android","v2"]`.
Different values can become conflict candidates within the same scope and
version. Free prose, unclear scopes and nuanced conditions can be missed.
A replacement alone does not establish a contradiction. Keep conflicting
records for human review.

## Enable Local AI

In `orca-pod-setup` choose **Project memory → Local AI** and click
**Generate YAML**. The agent installs the model and updates the index once
the saved YAML passes validation. All projects for this user share the files
in `~/.orca-pod/models-v1/models/G_E5/`. Each project has its own index.
The commands below configure memory separately from the form.

Local AI uses multilingual E5-small in Node.js without a background
server. The download includes the tokenizer. ONNX Runtime requires extra
disk space. The `list` command shows measured costs and test conditions.

```bash
node "$POD/scripts/memory-model.mjs" list
node "$POD/scripts/memory-model.mjs" status
```

| ID | MB | Dimensions | Runtime |
| --- | ---: | ---: | --- |
| `e5-small` | 135.39 | 384 | ONNX Q8, multilingual, CPU / DirectML / Core ML |

The first installation requires npm and a compatible ONNX Runtime binary.
Skip `install` if already installed. Use `use local` to enable semantic search
for this user and project only.

```bash
node "$POD/scripts/memory-model.mjs" install
node "$POD/scripts/memory-model.mjs" use local
node "$POD/scripts/memory-sync.mjs" --index-only
node "$POD/scripts/memory-query.mjs" status
node "$POD/scripts/memory-query.mjs" search "How do I stay online when using a camera?" --explain
```

After sync, compare `result.chunks` and `result.vectors` in
`memory-query.mjs status`. In Local AI, `profileSpace` matches `space` from
`memory-model.mjs status`. The `selectedSpace` value also includes the chunking
version. Compare it with `space`, the space stored in the index.
`compatible` checks the vector space, input hashes, row count, norms and
matrix checksum without loading the model. Check weights separately with
`memory-model.mjs status`.
If it is false, the authorized writer can run
`memory-sync.mjs --index-only` outside review.

Changes to the model, tokenizer, prefix or chunking require compatible vectors.
Matching dimensions alone are insufficient. Search never downloads weights or
indexes documents. The local selection follows the project's real path, so a
moved project may need a new selection.

### Compute device

Select **Automatic** in full setup or run `memory-model.mjs use local auto`.
On first use the benchmark measures a cold query, three warm queries and
three warm passages after a warm-up. It uses fixed texts and checks both
embeddings against CPU output (cosine at least 0.99). The score in milliseconds
is the cold query plus one median warm query and eight median passages.
CPU wins unless an accelerator saves more than 10%. Among qualifying devices
within 5% of the fastest, lower peak process RSS wins. RSS excludes dedicated
GPU memory. Each probe runs separately with a 15-second timeout.

The shared `device-benchmark-v1.json` in the model directory stores measurements
and a hardware fingerprint. A new model, OS build or detected adapter list
invalidates the recommendation at setup. Queries never run benchmarks.
An older CPU-only selection keeps working until the next authorized sync resolves Auto.

- `cpu` uses one inference thread. It works on all supported platforms.
- Windows offers `dml:N` for compatible DirectX 12 adapters found through DXGI.
  Windows PowerShell must be able to enumerate adapters. Discovery failure leaves CPU available.
- macOS offers `coreml`. Apple controls placement across CPU, GPU and Neural Engine.
  Both accelerator providers can run unsupported operations on CPU.

Run `devices` for the IDs on this computer. Run `benchmark` to refresh measurements,
for example after a driver update. It does not change any project settings.
Replace `cpu` below with the desired ID or `auto` to apply the recommendation.

```bash
node "$POD/scripts/memory-model.mjs" devices
node "$POD/scripts/memory-model.mjs" benchmark
node "$POD/scripts/memory-model.mjs" use local cpu
node "$POD/scripts/memory-sync.mjs" --index-only
```

Changing the resolved device changes the vector space, so sync rebuilds those
vectors. Full setup handles this automatically. See `preference` and `device`
in query status. Auto can retry indexing on CPU. An unavailable manual device
stops setup. Search can fall back to Basic and records the reason in diagnostics.

### Search quality in the form

The fixed OrcaPod-Search test has 120 documents. For 100 queries with known
answers, Basic and Local AI (CPU) returned at least one relevant source in
the first five results 62 and 95 times respectively. At rank one the counts
were 51 and 79. For 20 queries without an answer, the counts of nonempty
results were 11 and 20. These are sample counts, not predictions for your project.
To reproduce from the Orca Pod repository with installed E5 and the original
external data files, run `node test/memory-quality.mjs /path/to/OrcaPod-Search`.

### Offline import

By default `ORCA_MODEL_HOME` is `~/.orca-pod/models-v1`, outside the
project. Set it to an absolute, private location before any command to
isolate a test. Settings are in `projects/`, shared weights in `models/`
and optional dependencies in `runtime/`. On an online host run the first
command once and transfer that runtime directory to the offline host with
the same platform and Node.js ABI. For the second command set `E5_DIR`
to a directory containing `onnx/model_quantized.onnx`, `tokenizer.json` and
`tokenizer_config.json` from the exact revision in
`scripts/memory-models.json`. The import verifies file sizes and SHA-256.
Then run the selection and sync commands above. Keep the offline host
disconnected to exclude any external providers.

```bash
node "$POD/scripts/memory-model.mjs" runtime
```

```bash
node "$POD/scripts/memory-model.mjs" import "$E5_DIR"
```

### Switch off Local AI

Choose Basic to stop using the model. The second command removes only
derived project vectors. The optional third command removes shared model
files, which can affect other projects using the same model home.

```bash
node "$POD/scripts/memory-model.mjs" use basic
node "$POD/scripts/memory-sync.mjs" --index-only --drop-vectors
```

```bash
node "$POD/scripts/memory-model.mjs" remove
```

## Diagnose search and save evidence

A full ID query returns `direct` in `diagnostics.mode`. Local AI can skip
embedding a unique exact identifier, indicated by `diagnostics.skipped`
set to `true`. Inspect the installation with `memory-model.mjs status`.
For a damaged model, check other projects using the same weights before
removing and importing it again.

- Read `diagnostics.selection`, `mode` and `reason` on a search. A missing
  file, timeout or mismatched space can trigger Basic. Verify the selected
  installation and sync outside review. No automatic model substitution.
- `STALE` means that the snapshot differs from the project. Check
  `freshness.added`, use `show` for a new report and verify old excerpts
  against current files. Report `unavailable` explicitly. For a missing or
  corrupt index, read the source directly and leave repair to the writer.
- Start from `MEMORY.md` and `activeContext.md`. Treat notes as context.
  Hand off the decision, IDs, lines, verification and open questions.
  During review keep memory, caches, indexes and graphs read-only.
- Follow the [record examples](SKILL.md). Only Implementer writes in a
  pipeline, outside review, subject to the applicable verdict. In standalone
  work label your own verification `self-checked`. Keep accepted ADRs and
  records immutable. Use a new record with `supersedes` for a correction.
  Run one authorized `memory-sync.mjs --record -` with JSON on stdin.
  Check record, index, graph and overall results separately before retrying.
  Never remove another writer's lock.
  If a writer was interrupted, first verify that the process identified in
  `.orca-pod/memory/.sync.lock` has stopped and no writer is active. Only
  then may the authorized writer remove the abandoned lock and run
  `memory-sync.mjs --index-only`. This clears unfinished temporary files,
  preserves linked records and never invents a missing task. Check the
  original task ID before retrying a record.

## Upgrade and rollback

Use these steps at the existing project root outside review. Back up
`AGENTS.md`, `.orca-pod/memory/` including `records/` and `deltas/`,
`.orca-pod/reports/`, `docs/superpowers/`, and any referenced files outside
the scanned corpus. Keep the previous skill directories and the matching
`.index/` snapshot together outside the project. Install the updated skills
side by side. Point `POD` to the new copy. Preview changes locally.

Use [`orca-pod-memory-migrate`](../orca-pod-memory-migrate/SKILL.md) or run
the commands below. Basic can read an old snapshot without writing to disk.
The `migrationRequired` flag identifies a v1 index.

```bash
MIGRATE="$POD/../orca-pod-memory-migrate"
node "$MIGRATE/scripts/migrate.mjs" --preview
```

Check the proposed changes and retired files. Run `memory-lint.mjs` for warning
details. If `blocked` is `true`, stop and resolve custom edits in the `AGENTS.md`
block with the owner. An explicit E5 selection is protected. Retired model
settings fall back to Basic and leave downloaded weights intact.

```bash
node "$MIGRATE/scripts/migrate.mjs" --apply
node "$POD/scripts/memory-query.mjs" status
node "$MIGRATE/scripts/migrate.mjs" --preview
```

Confirm `CURRENT`, version 2 for `schemaVersion` and `algorithmVersion`,
`selection` set to `basic` and zero vectors. Repeating the operation leaves
files unchanged. Notes and records are preserved. After a failure resolve
the cause and preview again. For rollback restore the previous managed block
and matching skills, keeping current notes. Set `OLD_POD` to that copy and
rebuild its compatible index.

```bash
node "$OLD_POD/scripts/memory-sync.mjs" --index-only
node "$OLD_POD/scripts/memory-query.mjs" context
```
