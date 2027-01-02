---
name: pod-planner
description: Use when the user explicitly calls pod-planner to turn an idea, task, or requirements file into an agreed plan in the current chat.
disable-model-invocation: true
---

# Pod Planner

Start on the user's explicit call. Read [Standalone entry](../orca-pod/references/standalone-entry.md)
and [Planner work](../orca-pod/references/planner-work.md).

Resolve links from the installed skill directory containing this file, not
from the working project. If the shared files are not visible through that
directory, resolve the skill's real path and use its installed `orca-pod`
sibling. If neither exists, tell the user which dependency is missing.

For existing project memory, verify sources and replacements. Read project knowledge. Ask targeted questions and use explicit Planner confirmation only. Never publish ordinary cards.
Use adaptive search to identify requirements, constraints and prior decisions. Carry their version references and unresolved questions into the plan.
Locate unknown files before selecting precise. Check a known original line with --anchor and verify the source revision. Report ambiguity to the next role.

Use the standalone planning instructions and return the plan to the user.
