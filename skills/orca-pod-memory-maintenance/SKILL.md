---
name: orca-pod-memory-maintenance
description: Manually inspect and maintain local Orca Pod project knowledge, dependencies, conflicts, Wiki edits and retention. Run only on an explicit request.
---

# Manual project memory maintenance

Run from the target worktree with a current Orca Pod installation. Never schedule this skill. Planner and reviewers in an active review cannot maintain the store. A request to search or edit code does not start maintenance.

1. Read `memory-query.mjs status`. Stop dependent actions if registration, deletion barriers or migration are incomplete. Preview the selected scope and limits with `node <skill>/scripts/maintain.mjs Balanced`. Light checks technical integrity and source changes. For Balanced the script returns flagged claims, candidates, link counts and summary counts. The active agent checks the affected attributes, duplicates, dependencies, applicability, disputes and retention. Deep requires a verified Full backup before inspecting history and proposing new knowledge. Custom reads JSON limits from stdin.
2. Run `node <skill>/scripts/maintain.mjs Balanced --apply`. Follow each finding with `memory.mjs show -`, links and the primary source. Compare independent evidence and record verified changes through the normal service. For Wiki conflicts keep competing text intact. Resolve intent through Planner. Do not infer confirmation or change a verdict.

   For each affected attribute in Balanced or Deep, get the full version with history, inspect its values and original units, then compare the name and any proposed alias separately in the registry. Use the actual registry scope (a string, default `project`). Set `M` to the sibling `orca-pod/scripts/memory.mjs` and substitute the affected name and version in this example.

   ```bash
   node "$M" show - <<< '{"value":"VERSION_ID","history":true,"detail":"verification"}'
   node "$M" candidates - <<< '{"name":"connectTimeout","scope":"project","definition":"Time to establish a connection","dimension":"time","type":"number"}'
   ```

   Compare definition, scope, units, type, dimension, evidence and barriers. A similarity score cannot establish equivalence. Reuse an existing ID when the meaning matches. To add a verified alias use `attribute` with that `attributeId` and its exact definition as shown in the [memory guide](../orca-pod-memory/README.md). Keep uncertain attributes distinct and report the possible duplicate. Report skipped checks if the budget runs out. The script does not audit every alias in the registry.
3. For Deep use `--apply -` with a JSON object containing `candidates` (ordinary publish fields and stable operation IDs). The service forces CANDIDATE. Only include an `erase` list of exact knowledgeId and expectedVersion pairs for reviewed PERSISTENT cleanup with no outstanding dependencies. Never lower protection. Include an expiryEvent only after observing that event. No cleanup based on age or popularity.
4. A non-null resume field is the run ID for the same manual profile and limits. Continue with `--apply -`, the same scope and inputs, that resume value and a fresh operation ID for each next page if the authorized budget allows. Use the same ID and body only when retrying the same request. Preserve a stopped cursor for the next manual invocation. Review the before and after counts, backup status, skipped items, remaining contradictions and cleanup stage. Report incomplete work explicitly. Ordinary tasks never resume this session.

## Review missing citations after migration

Only after a completed migration, use the following scope for a request to
check missing legacy sources. Set `H` to this skill's `scripts/maintain.mjs`.
Keep the same scope on every page. The CLI creates a new operation ID if
omitted. Supply one explicitly if you need to retry a request.

```bash
node "$H" Balanced --preview - <<< '{"missingSourcesOnly":true}'
node "$H" Balanced --apply - <<< '{"missingSourcesOnly":true}'
node "$H" Balanced --apply - <<< '{"missingSourcesOnly":true,"resume":"RUN_ID"}'
```

Use the last command only when the previous page returned a resume ID.
Balanced, Deep and Custom also include these checks in ordinary scans.
Report unique paths separately from the affected versions. For each
`findings[].missingSources` entry keep the version ID with the original path.

- For `rename-candidate`, inspect both sides of the reported local Git
  commit and compare the current file with the exact claim. Git similarity
  alone does not establish that the claim is still true.
- For `present-unverified`, check whether the file at that path still
  supports the claim. A recreated file may have different contents.
- Keep `unresolved` and `no-history` open. Flag `excluded`, incomplete Git
  inspection and any budget omissions. Retry an incomplete check with
  `knowledgeIds` scoped to the affected entries and an adequate budget.

Report stale claims and independent evidence. Follow the normal versioned
workflow for verified changes. Never rewrite an imported task, automatically
trust a candidate, or delete knowledge just because a path disappeared.
