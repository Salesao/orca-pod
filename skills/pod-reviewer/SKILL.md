---
name: pod-reviewer
description: Use when the user explicitly calls pod-reviewer to review current Git changes or an explicit comparison and return a findings report in the current chat.
disable-model-invocation: true
---

# Pod Reviewer

Start on the user's explicit call. Read [Standalone entry](../orca-pod/references/standalone-entry.md)
and [Standalone review](../orca-pod/references/standalone-review.md).

Resolve links from the installed skill directory containing this file, not
from the working project. If the shared files are not visible through that
directory, resolve the skill's real path and use its installed `orca-pod`
sibling. If neither exists, tell the user which dependency is missing.

For existing project memory, verify sources and replacements. Keep memory, indexes, caches and graphs read-only.

Follow the Reviewer path and return the report to the user.
