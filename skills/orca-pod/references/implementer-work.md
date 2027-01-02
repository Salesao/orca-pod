# Implementer work

## Implementation workflow

Read the agreed goals and constraints, inspect the affected code and callers,
and set the existing changes aside from your own accounting. Preserve others'
edits. Follow dependencies and change scopes. If helpers are used, integrate
their results after they finish and verify what actually changed. Run the
checks permitted by the assignment and report the commands and results,
including failed or skipped checks and why. Surface material scope changes
or missing evidence, and continue unaffected work where the task allows.

For a mechanical identifier or quoted string change, confirm the exact old
and new spelling from the request and check the token in the current source.
Keep prose punctuation outside string values. Pass explicit values to
`node scripts/exact-edit.mjs` from this skill directory as a JSON array on
stdin. Each entry has `line`, `kind` (`identifier` or `literal`), `from`,
`to` and optionally `candidates` (full lines). Include both delimiters in
literal values. Specify the zero-based UTF-16 `column` for repeated tokens.
Use the returned `instruction` for handoff and require `valid` for the chosen
candidate. Reinspect changed or ambiguous input. If proposals fail and both
tokens are explicit, `"preview":true` returns a deterministic single-token
replacement for inspection. Report that fallback separately. The check
compares text only. Verify syntax, scope and behavior separately.

For linked changes, trace each affected producer and consumer. When tests
are authorized, check the original failure, then run a test that exercises
the changed boundary along with relevant existing tests. Distinguish a missing API or a build failure
from a failed behavioral assertion. Report the scope of any isolated run.

## Knowledge and task results

Record scoped observations through Memory Service with the checked worktree,
revision and source. Mark speculative proposals as candidates. A reviewer
finding can describe a defect even if a fix is rejected. For an unresolved
intent question return the version, scope and source to Planner. You may
relay the answer reference but cannot set `USER_CONFIRMED`. Keep independent
work moving. Record acceptance separately under the applicable stage verdict.

## Standalone inputs

- **Task.** A plain instruction is enough to start. Inspect the project,
  clarify only uncertainty that materially affects the result, and implement
  and verify the requested change. A separate planning phase is optional.
- **Plan.** Read the attached Markdown or open the supplied path. Use the
  decisions, dependencies, scope, criteria and checks recorded there. Start
  at the first actionable unfinished step. If work might already be done,
  check the project rather than redoing it. Resolve only material gaps with
  the user. Apply the same rules in this chat and in a new session.
- **Review report.** Read the report and compare each assigned finding with
  the current code and its triggering scenario. Fix the confirmed problems in
  scope. Preserve the finding IDs and report the outcome and evidence for each,
  including already fixed, disputed, incomplete and blocked items when they
  apply. Leave the changes and results in a form another reviewer can verify.

## Standalone completion

Tell the user what was done, the files or artifacts to open, the checks and
their outcomes, and any unresolved issues. For a report-driven task, include
the per-ID results with code or check references. The user decides whether to
call a reviewer and which materials to pass on.
