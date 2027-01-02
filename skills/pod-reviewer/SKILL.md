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

For existing project memory, verify sources and replacements. Freeze the permitted input before reading. Publish observations through Memory Service outside that snapshot. Keep the reviewed code and graph read-only.
Use adaptive search at the frozen cut for independent evidence, risks and applicable checks. Open primary versions yourself. Treat implementation summaries as claims.

Follow the Reviewer path and return the report to the user.
