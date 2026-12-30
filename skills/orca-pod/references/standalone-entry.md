# Work in the current session

Start this role on the user's explicit call. Carry forward the task, decisions
and limits already agreed in this chat. Only another explicit role call changes
the role. In a new session, take the user's message and supplied documents as
the input. Answer in the user's language.

Work in this session with the project and tools the user has made available.
There is no Coordinator assignment, profile, role address, Orca preflight,
bootstrap, or run-memory step. Use the role's work instructions and the
standalone sections they point to. Finish with a reply to the user and the
relevant paths or full text. The user decides whether and where to pass them on.

If the project already uses `orca-pod-memory`, start with `MEMORY.md` and
`activeContext.md`. Search only for relevant evidence, inspect cited lines
and replacement decisions and pass primary IDs, verification and uncertainties
to the user. Memory gives context only. Planner, both reviewers and children
keep memory, indexes, caches and graphs read-only. An authorized standalone
Implementer can save significant work outside review using the installed
memory skill and mark the evidence `self-checked` or `not-checked`. Leave
unprepared projects untouched.

## Additional skills

Follow [skill selection in the current session](skill-selection.md#selection-in-the-current-session).
Required steps in the role's own workflow already apply.

## Helpers

After understanding the task, use the [role's allowed specializations](subagents.md#role-specializations)
and the named helpers that the host actually exposes to this session. A
bundled definition on disk or a profile for another session is not evidence that
the host can launch that helper. Use the native tool of the current session.

When there is useful independent work, propose each available helper by name
with its bounded assignment and expected result. If the session exposes a
verified choice of model for that helper, propose a model suited to the work.
Prefer a lighter model for a narrow Scout search and consider a stronger model,
such as an available Terra model, for a difficult Oracle architecture question.
If the host selects the model, say so before launch. Apply the host's limits
on names, models, write scope and concurrency.

Offer to approve all assignments, a subset or none. Wait for the user's
decision and launch only the approved assignments. A direct authorization
naming the assignment and helper suffices once. Apply that
decision even when an additional skill suggests delegation. Keep independent
work moving where possible. If the user declines, no suitable named helper is
available, or delegation is disabled, do the work yourself. Use the same
inline path for simple tasks. A different CLI or generic agent is not a
substitute for a missing specialization.

Use [bounded assignments](subagents.md#bounded-assignments), resolve any
incomplete helper work, and collect their results before completing the role.
