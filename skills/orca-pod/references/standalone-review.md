# Standalone code review

Use the common [review method](review-protocol.md#review-work),
[severity scale](review-protocol.md#1-severity-scale-and-blocking) and
[finding format](review-protocol.md#2-finding-format-and-registry). The
managed protocol's stage verdicts, attempt limits and delivery apply to
managed runs. Here, give the report to the user.

## Memory during review

Establish the comparison and supplied materials before consulting memory.
When working on changes alone set `ORCA_CHANGES_ONLY=1` for yourself and every
helper. Use the [frozen review procedure](review-protocol.md#memory-snapshot)
with `ORCA_MEMORY_ROLE=reviewer` or `chief`. The user may provide additional
material on a later pass. A memory hit does not count as supplied material.

## Current Git changes

Use the comparison the user supplies, including a commit range (with the
requested comparison semantics), patch, or file scope. A file list narrows
the current changes to those files unless the user gives a different base.
With a patch, review the patch and read relevant project context where it
is available. A commit range limits which edits are reviewed. Read callers
and other dependencies as needed to establish consequences.

By default, find the Git root and run these read-only commands there:

```bash
git --no-optional-locks status --porcelain=v1 --untracked-files=all --ignore-submodules=none -- . ':(top,exclude).orca-pod/reports/standalone/'
git --no-optional-locks -c diff.autoRefreshIndex=false diff --cached --no-ext-diff --no-textconv --ignore-submodules=none --submodule=short -- . ':(top,exclude).orca-pod/reports/standalone/'
git --no-optional-locks -c diff.autoRefreshIndex=false diff --no-ext-diff --no-textconv --ignore-submodules=none --submodule=short -- . ':(top,exclude).orca-pod/reports/standalone/'
git --no-optional-locks ls-files --others --exclude-standard -z -- . ':(top,exclude).orca-pod/reports/standalone/'
```

Keep the same read-only Git options when narrowing or changing the comparison.

Inspect the index against HEAD, or against the empty tree before the first
commit. Inspect the worktree against the index separately, even when edits
to the same file cancel each other out in the combined diff. Open each new
non-ignored file and examine deletions, renames and unmerged entries using
their available versions. For a changed submodule, inspect its changed
commit or available local changes when they are relevant. Use the affected
version of a file and its callers when reporting a finding. Exclude
artifacts created for the review itself.
Capture the comparison before writing the report. Record the base commit
when it exists, the files or scope inspected, and any limits on coverage.

If Git is unavailable, use an explicit comparison if supplied or ask for
one. If Git inspection fails, report the error and establish a readable
comparison. If all current change sources are empty and no comparison was
supplied, say that there are no current changes and ask which refs or patch
the user wants to compare. Wait for that choice before reviewing history.

## Reviewer

Review the selected changes using any supplied task context. State the
actual scope. If there are no confirmed findings, say so for that scope.
If a previous report is supplied, use its existing IDs for the same
findings and assign unused IDs to new findings. On a requested recheck,
verify the fixes in scope and report the result against the original IDs.

## Chief Reviewer

Before starting the review, establish the comparison. For the default Git
scope, inspect status first to tell whether there are changes. Then identify
which task, plan or previous report the user supplied in this chat or
explicitly asked you to retrieve. A report, plan or task file that happens to
exist in the repository or history does not count as supplied context.

If there are only changes and the user has not already asked for a
changes-only review, offer once to add the task, plan or previous report,
or to proceed on changes alone. Wait for the user's answer before opening
the changes for review, searching for context, running review checks or
writing a report. A request to review only the changes already makes that
choice. Use the material the user supplies or points to.

- With a previous report, check each finding against the current code and its
  triggering condition. Keep its ID. Report which findings are verified
  closed, open, incomplete, or cannot be verified, with supporting evidence.
  Add new findings without reusing IDs.
- With a task or plan, check the cumulative result against the stated
  criteria, using the code, affected callers and available check evidence.
  State criteria that cannot be verified.
- With both kinds of input, do both checks. With changes alone, review them
  as Reviewer does and state that requirements and earlier finding closure
  were outside the review. With just one extra source, name the checks it
  supports and any checks left outside the scope. Base conclusions on that
  coverage.

## Portable report

Leave source files, the index and Git history untouched. Use existing
inspection tools or other read-only checks permitted by the assignment.
Keep ad hoc checks in memory, including captured output. For example, pass
a Node check on standard input and use the child process result to inspect
stdout, stderr and the exit code. This also applies to the system temporary
directory: do not create scratch scripts, redirect output to files or run
cleanup commands. If a check requires extra writes, record the coverage gap.
Use these sections so a user or another agent can continue from the report:

- **Scope** — the selected change and its base, and the task, plan or prior
  report used where applicable.
- **Findings** — each stable ID (`R<n>` for new Reviewer findings or `C<n>`
  for new Chief findings), severity, file and line, triggering scenario,
  consequence and applicable criterion. State explicitly if there are no
  confirmed findings.
- **Previous findings and criteria** — when relevant, the result and
  evidence for each prior ID or criterion. Keep the prior IDs intact.
- **Checks and limitations** — what was inspected or run, the relevant
  results, and what remains unverified.

Save a new Markdown report even if there are no findings. Default to a
unique file under `.orca-pod/reports/standalone/` in the project, or use the
user's requested report path. Write only the report and its parent directory.
Keep existing reports for reference. Return the path and the outcome to the
user. If tools or permissions prevent writing, return the full report in
the reply.
