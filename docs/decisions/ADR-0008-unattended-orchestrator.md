# ADR-0008: The orchestrator can run unattended behind a supervisor

- Status: proposed
- Date: 2026-12-02
- Decided by: Luan Tran (owner), who asked for good-ideas' unattended agent runner in
  every project through the core, and keeps merging with the owner; the list of refused
  steps is drafted by Claude and awaits the owner's review

## Context

An orchestrator session holds owner-only commands and questions until the owner answers
on the board, 30 minutes each by default. With nobody at the board a feature spends that
time waiting and then ends its turn on a question it could have settled itself.

good-ideas solved this for single runs with `tools/agent-runner` (its ADR-0007): a
program answers in the owner's place, refuses the owner's steps and logs each decision.
happy-clink and ai-editor-partner have only the orchestrator.

## Decision

- `runtime.claude.unattended.enabled: true` in `project.yaml` turns the mode on. Without
  it nothing changes. An unclear setting stops the orchestrator at start-up.
- Nothing waits for an answer. `orchestrator/unattended.mjs` decides at once:
  - a step only the owner may take is refused, and the agent is told to carry on and
    list it under "Decisions needed";
  - a question gets the option marked "(Recommended)", else the first; one about an
    owner's topic (money, merging, releases, credentials, ...) is refused;
  - everything else runs.
- The check is a `PreToolUse` hook, because allow rules in a project's
  `.claude/settings.json` approve calls before `canUseTool` is asked. `canUseTool`
  repeats it and answers the questions. If the check itself fails, the step is refused.
- The refused steps are those the orchestrator already holds for approval, plus secrets,
  discarding work, adding `ready`, removing a review hold, direct database access, other
  machines, messages and payments, writing MCP tools, and the agent's own controls. A
  project adds its own with `unattended.blocked` and `unattended.owner_topics`.
- Every decision is a JSON line in `.orchestrator/logs/`. Refusals and answers also show
  in the board's chat panel, and a turn with a refusal leaves the feature "waiting for
  the owner" with its final message.
- The AI reviewer is unchanged; it never asked the owner. `gates.merge` still decides
  who merges, and the coder never does.

## Alternatives considered

- **Copy the runner into each project.** Three copies of one policy would drift, and the
  board would not show those runs.
- **Set the approval timeout to zero.** Refuses the harmless questions too, and allow
  rules would still go around the check.
- **`bypassPermissions`.** No gate at all.

## Consequences

- The owner reads "Decisions needed" after a turn instead of answering during it. A
  reply does not unlock a refused step: the owner takes it on the board or by hand, or
  turns the mode off.
- The rules match command text. A script the agent writes, or an unusual spelling, can
  do what they do not see. Tokens with few rights and branch protection stay the real
  limits.
- Some harmless commands are refused, such as `psql` on a local database. The feature
  then waits for the owner although the work may be complete.
- Local branches and the stash are not protected, unlike in good-ideas' runner: each
  feature has its own clone.
