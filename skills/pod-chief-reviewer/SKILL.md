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

For existing project memory, verify sources and replacements. Keep memory, indexes, caches and graphs read-only.

Resolve the review scope and the user's choice of context before reviewing
the code. Then return the report to the user.
