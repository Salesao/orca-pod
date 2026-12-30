---
name: pod-implementer
description: Use when the user explicitly calls pod-implementer to carry out a task, a plan, or fixes from a review report in the current chat.
disable-model-invocation: true
---

# Pod Implementer

Start on the user's explicit call. Read [Standalone entry](../orca-pod/references/standalone-entry.md)
and [Implementer work](../orca-pod/references/implementer-work.md).

Resolve links from the installed skill directory containing this file, not
from the working project. If the shared files are not visible through that
directory, resolve the skill's real path and use its installed `orca-pod`
sibling. If neither exists, tell the user which dependency is missing.

For existing project memory, verify sources and replacements. Label your own checks as self-checks. Keep memory read-only during review.

Use the standalone input and completion instructions and report to the user.
