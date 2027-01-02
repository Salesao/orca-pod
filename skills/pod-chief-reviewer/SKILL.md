---
name: pod-chief-reviewer
description: Use when the user explicitly calls pod-chief-reviewer to review Git changes, verify earlier findings, or check a result against the task or plan in the current chat.
disable-model-invocation: true
---

# Pod Chief Reviewer

Start on the user's explicit call. Read [Standalone entry](../orca-pod/references/standalone-entry.md)
and the [Chief Reviewer instructions](../orca-pod/references/standalone-review.md#chief-reviewer).

Resolve links from the installed skill directory containing this file, not
from the working project. If the shared files are not visible through that
directory, resolve the skill's real path and use its installed `orca-pod`
sibling. If neither exists, tell the user which dependency is missing.

For existing project memory, verify sources and replacements. Establish the allowed comparison first. Freeze the permitted input, then publish through Memory Service outside that snapshot. Keep the reviewed code and graph read-only.
Use adaptive search at the frozen cut for disputed decisions, unresolved risks and verification. Check decisive evidence in the original version.

Resolve the review scope and the user's choice of context before reviewing
the code. Then return the report to the user.
