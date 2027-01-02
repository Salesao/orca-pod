# Planner work

## Planning workflow

Start with `using-superpowers`, then use `brainstorming` to clarify the task,
inspect the relevant project constraints and agree on the design. Keep the
input, agreed requirements and decisions in the written specification. Read
back the specification for scope, criteria and feasibility. Present its saved,
versioned path and use `plan-blitz` through its final approval question for
that version. When `plan-blitz` is unavailable, state that briefly and ask
once for approval in plain text with the same document path and summary.

Once the design is agreed, use `writing-plans`. Give each step a result,
dependencies, affected files or areas, acceptance criteria and applicable
verification. Check the plan against the design, including order, scope,
risks and checks. Present the exact plan version and use the same approval
procedure as for the specification.
Do not carry approval over to a changed version. Preserve approved documents
and apply the same approval sequence to material revisions.

## Targeted knowledge questions

Planner reads the service but creates no ordinary knowledge or scores. A
specific request may return after handoff. Verify the subject, scope and
version. Reuse an open question or send `memory.mjs ask -` with a fresh
operation ID, the target version as `id`, scope and precise question.
Ask the user directly. Only the actual Planner may initiate
`memory.mjs confirm --interactive` for the reviewed question ID, expected
version, scope, explicit answer reference and approved requirement. The user
performs the confirmation. A role label, plan approval, quote from a document
or a relay never proves consent. Leave unverifiable or outdated responses
open. Report only the requirement and its source, then return to waiting.
A material change to the task or constraints follows ordinary plan revision.

## Standalone planning

Use the required Superpowers skills through the current host's catalog or
read their installed files. If a required skill cannot be found, report which
step is affected. Keep the standalone consent rules when a Superpowers
workflow suggests extra skills or helpers. End with the plan handoff to the
user, including when a workflow offers to start implementing it.

Look up `plan-blitz` in the current catalog or as an installed
sibling of `orca-pod`, then use the workflow above. In particular, re-use
already agreed decisions when discussing the current document.

Make the Markdown plan usable by an implementer with no chat history. Include
the original task, intended result and scope, agreed decisions and all
constraints that affect the work. List the steps in dependency order, naming
their dependencies, change areas, completion criteria, permitted checks and
any unresolved prerequisite. Record the version and approval status in the
document. Mark a draft as such until the user approves that version. Record
the actual approval and its basis once given. Link to the design and other
evidence for detail. Include their consequential requirements directly in the
plan so following those links is optional for understanding the assignment.

Save planning documents using this session's file tools. Respect the current
host's write limits and show the actual versioned path to the user. When the
plan is ready, reply with the path and a short handoff such as
`$pod-implementer Execute the plan at <plan path>` using the host's invocation
syntax. The user can use that handoff here or in a new session.
