# Claude orchestrator

The Claude orchestrator runs one long-lived Claude session per feature and links it to
the board, so the owner can talk to the agent at any stage and keep editing a pull
request by chat. It replaces Symphony for a project that sets
`runtime.orchestrator: claude`. Why it exists and what it changes is in
[ADR-0001](decisions/ADR-0001-claude-session-orchestrator.md).

## How it works

```mermaid
flowchart LR
  O[Owner] -- chat, answers, approvals --> B[Board]
  B -- long poll /api/agent/inbox --> R[Orchestrator]
  R -- /api/agent/events --> B
  R -- resume session --> C[Claude session<br/>per feature]
  C -- gh, git --> G[GitHub issue + PR]
  R -- polls ready label --> G
```

- `ready` on an open issue starts the feature's session with the `WORKFLOW.md` prompt.
  When the agent hands off and the owner asks for rework (the board adds `ready`
  again), the same session resumes with "attempt N".
- A chat message resumes the session at any stage. Before `ready` the agent may read,
  discuss and refine the plan, but may not branch, commit or open a pull request.
- Messages sent during a turn are queued and arrive together as the next turn.
- The agent asks with `AskUserQuestion`; the question appears in the panel with its
  options. Merging, force-pushing, pushing to the default branch, deploying and writing
  outside the workspace wait for "Allow" or "Deny". After
  `runtime.claude.approval_timeout_minutes` (30) without an answer, the step is refused
  and the feature waits for the owner.
- The panel always shows the command that continues the session by hand. "Ngưng chạy,
  tự tiếp quản" (stop and take over) stops the running turn first; the orchestrator then
  leaves the feature alone, keeping new messages, until "Trả lại cho Claude" (hand back
  to Claude). Stop Claude before opening the session, so the two do not write to it at
  once.

The orchestrator only calls out to the board. The board never calls the orchestrator,
so a Mac behind a home router needs no open port or tunnel.

## Settings

In `project.yaml`:

```yaml
runtime:
  orchestrator: claude
  agent: claude
  host: mac # default; ORCHESTRATOR_HOST overrides it
  max_concurrent_agents: 1
  claude: # all optional
    model: null # Claude Code's default when null
    max_turns: 200 # agent steps per message
    approval_timeout_minutes: 30
    poll_seconds: 30
    unattended: # see "Running unattended"
      enabled: false
  chat: # read by the board
    stale_hours: 24 # warn when a chat's workpad stands still this long
```

No orchestrator takes a feature labelled `agent:chat` or `agent:chat-<suffix>`: the
owner's chat builds those itself through the board (see "The owner's chat builds a
feature" in `docs/board.md`). `AGENT_NAME` cannot be `chat` or start with `chat-`.

`WORKFLOW.md` keeps its role: its prompt is the first turn of an approved feature, and
its `hooks.after_create` makes each feature's copy of the repository. Where the prompt
names the `github_api` tool, the agent is told to use `gh` instead.

Install the SDK in the project: `npm install @anthropic-ai/claude-agent-sdk`, and add
`"orchestrator:start": "node --env-file-if-exists=.env .project-os/orchestrator/start.mjs"`
to `package.json` if the project predates core 0.6.0.

Environment:

| Variable                  | Where      | Value                                                                  |
| ------------------------- | ---------- | ---------------------------------------------------------------------- |
| `AGENT_TOKEN`             | Both sides | 32+ random characters here; the board may hold only its fingerprint    |
| `AGENT_NAME`              | Orchestr.  | This agent's name when several share a board; see below                |
| `BOARD_URL`               | Orchestr.  | The board's address; https unless local or an internal hostname        |
| `GITHUB_TOKEN`            | Orchestr.  | A token for the agent's `gh`: issues, PRs and contents read/write      |
| `ORCHESTRATOR_STATE`      | Orchestr.  | State folder; defaults to `.orchestrator/` in the project              |
| `ORCHESTRATOR_HOST`       | Orchestr.  | `mac` or `dokploy`; overrides `runtime.host`. The image sets `dokploy` |
| `CLAUDE_CODE_OAUTH_TOKEN` | Dokploy    | From `claude setup-token`; or set `ANTHROPIC_API_KEY`                  |

The agent's environment gets everything except `AGENT_TOKEN`, `BOARD_URL` and the
board's own secrets.

## On the Mac

1. Sign in once with `claude` in a terminal. The orchestrator uses that login.
2. In the project, run `node .project-os/board/token.mjs agent <name>`. It writes
   `AGENT_NAME` and a new `AGENT_TOKEN` into `.env` and prints a `<name>=sha256:...`
   line: add it to the board's `AGENT_TOKENS` (Dokploy env) and redeploy the board. The
   token never leaves the Mac (see "Tokens that stay on their machine" in
   [the board docs](board.md)).
3. Put `BOARD_URL` and `GITHUB_TOKEN` in `.env` as well, then run
   `npm run orchestrator:start` and leave it running.
4. Features live in `.orchestrator/workspaces/<issue>`. To continue one by hand, press
   "Ngưng chạy, tự tiếp quản" and run the command it shows:
   `cd '<workspace>' && claude --resume <session id> --remote-control '<project> #<issue>'`.
   Remote Control lets you follow it from claude.ai/code or the Claude app; the
   orchestrator's own Agent SDK turns do not start Remote Control.

## On Dokploy

1. Create an Application from the project repository, build type Dockerfile, path
   `.project-os/orchestrator/Dockerfile`, build context the repository root.
2. Mount a volume at `/data`. It holds the state, the workspaces and the sessions
   (`/data/home/.claude`); without it every redeploy forgets every session.
3. Set `AGENT_TOKEN`, `BOARD_URL` (for a board in the same Dokploy project, its internal
   address such as `http://<board service>:8080`), `GITHUB_TOKEN` and
   `CLAUDE_CODE_OAUTH_TOKEN`. If `after_create` clones over SSH, add a deploy key under
   `/data/home/.ssh` or switch the hook to HTTPS with the token.
4. No domain or port is needed. To take over, open the container's terminal in Dokploy
   and run the command the board shows inside it.

The host comes from `ORCHESTRATOR_HOST` when it is set, else from `runtime.host`, else
`mac`. The Dokploy image sets `ORCHESTRATOR_HOST=dokploy`, so the same commit runs on
either host without editing `project.yaml`; keep `runtime.host: mac` there as the
default for running by hand. Moving between the two means stopping the orchestrator in
one place, starting it in the other, and copying the state folder and
`~/.claude/projects/` across if the running sessions should come along. Run only one
orchestrator per project, unless they have different names (below).

## Several agents on one board

Each orchestrator that shares a board sets `AGENT_NAME` (for example `luan-mac`,
`friend-mac`, `dokploy`) and its own `AGENT_TOKEN`; the board lists the pairs in
`AGENT_TOKENS` (see "Several agents" in [the board docs](board.md)).

- A named agent takes only the features labelled `agent:<its name>`. One without a name
  takes only features without an `agent:` label.
- If the board knows the token under another name, the orchestrator stops at start-up
  instead of acting for that agent.
- When the owner moves a feature to another agent, this one stops its turn, refuses what
  it was waiting on, keeps the session id in `previousSessions` in its state file and
  never touches the feature again unless it comes back, which starts a new session.
- Each agent needs its own GitHub token and Claude login, and its own copy of the
  repository's access (the SSH key or deploy key for the clone hook).

## AI reviewer

With `gates.merge: ai` in `project.yaml`, the orchestrator also reviews. Why and how it
decides is in [ADR-0005](decisions/ADR-0005-ai-reviewer-merges.md).

```yaml
labels:
  ai_review: symphony-ai-review # created on GitHub at start-up if missing
gates:
  merge: ai # owner (default) | ai
review:
  max_rounds: 2 # times a PR may go back to the coder before the owner decides
  owner_paths: # gitignore-style globs; a PR touching one goes to the owner
    - ".github/**"
    - "**/migrations/**"
```

1. The coder hands off with `ai_review` (or `human_review` when the issue carries
   `human_review` or `pilot_review`), after CI has run.
2. On its next poll the orchestrator that owns the feature finds the PR with
   `Closes #N`. Owner paths, CI that failed, is missing or cannot be read, and a draft
   are settled at once, without a session. Pending CI waits.
3. Otherwise it starts a fresh reviewer session for the head commit in
   `.orchestrator/review-workspaces/<issue>` (made by the same `after_create` hook),
   state in `.orchestrator/reviews/`. The reviewer may read, check the PR out and run
   checks; edits, pushes, comments, labels, merges and questions are refused.
4. Its last message ends with a JSON verdict. The orchestrator re-reads the issue and
   the PR, then merges at the reviewed SHA, sends the feature back with `ready`, or
   moves it to `human_review`, and says why in a comment.

The owner can still use every button in "Chờ duyệt", or add `human_review` to an issue
at any time to keep the decision. Reviews run one at a time, beside the coder's
`max_concurrent_agents`.

## Running unattended

With `unattended.enabled: true` the coder's session never waits for the owner. Why is in
[ADR-0008](decisions/ADR-0008-unattended-orchestrator.md).

```yaml
runtime:
  claude:
    unattended:
      enabled: true
      blocked: # optional: more steps only the owner may take
        - pattern: '\b(?:rm|mv)\b.*\bfixtures/' # in a command or a written file's path
          reason: delete kept data # completes "only the owner may ..."
      owner_topics: # optional: more topics the agent may not settle itself
        - "investment (?:rules?|thresholds?)"
```

Patterns are case-insensitive regular expressions. Quote them in YAML.

| The session wants to                               | What happens                                     |
| -------------------------------------------------- | ------------------------------------------------ |
| Take a step only the owner may take                | Refused at once; the agent carries on            |
| Ask a question                                     | The "(Recommended)" option, else the first       |
| Ask about money, merging, releases, credentials... | Refused; the agent writes the question down      |
| Do anything else                                   | Runs, also where Claude Code would ask the owner |

Refused steps:

- **Merging and gates**: merging or approving a pull request, force-pushing, pushing to
  the default branch, tags and remote deletions, releases, adding `ready`, removing
  `human_review` or `pilot_review`, board decisions over MCP, and the same through
  `gh api` or `curl`.
- **Secrets**: `.env` files (not `.env.example`), SSH keys, cloud, npm and GitHub
  credentials, listing the environment, and variables such as `$GITHUB_TOKEN`.
- **Production**: deploying, `kubectl`, `terraform apply`, `helm upgrade`, `psql` and
  other database clients, `ssh`, Docker on another machine, publishing a package.
- **Messages and money**: mail, chat webhooks, payment services, MCP tools whose name
  says they write.
- **The owner's work and the controls**: `git reset --hard`, `git clean -f`, skipping
  hooks, writing outside the workspace (the temporary folder is allowed), `.project-os/`,
  `.claude/settings*.json` and `.claude/hooks/`, the desktop and the owner's browser.

The text of commit messages, pull requests, issue comments and Markdown files may name
these commands.

After a turn with a refusal the feature shows "Claude chờ bạn" with the agent's final
message, which ends with "Decisions needed". A reply resumes the session but does not
unlock the step: take it on the board or by hand. The chat panel shows each refusal and
each answer given for the owner; `.orchestrator/logs/<date>.jsonl` also has the calls
Claude Code would have asked about.

The rules match command text, so a script can do what they do not see. Give the agent a
GitHub token without more rights than it needs, and protect the default branch.

## Limits of this version

- The board's relay is in memory. Restarting the board drops unsent messages and the
  live log; the sessions and their state are not affected.
- A turn that is running when the orchestrator stops is lost; the next message
  resumes the session from its last saved step.
- Review comments and failed checks do not reach the session yet; say so in the chat
  or use "Request changes".
- The coder and, with `gates.merge: ai`, the reviewer are the only roles. A planner
  session, a launchd service for the Mac and saving transcripts to the
  `board-sessions` branch are later changes.
- The reviewer's live log is in the orchestrator's output, not in the board's chat
  panel; its decisions are comments on the issue.
