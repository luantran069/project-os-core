# Changelog

## 0.13.0 (2026-12-11)

- Infrastructure is a provider-neutral model with one guide per provider (ADR-0008).
  `infrastructure/README.md` describes service roles (database, api, worker, web,
  board, special), `<slug>-<role>` naming, rules (one service per process, private
  database, domains only on entry points, secrets in the provider, zero-downtime
  redeploys, connection budget, backups, release order), the inputs to collect,
  verification and safety rules for agents.
- `infrastructure/dokploy.md` maps the model onto Dokploy, drawn from the
  Always-With-You project, with API calls checked against Dokploy v0.31.8: create the
  project, database, applications, domains, Compose services and backups, deploy and
  verify, without printing the secrets Dokploy returns.
- `infrastructure/aws.md` maps the model onto AWS: ECS Fargate services behind one
  Application Load Balancer, RDS PostgreSQL, ECR, Secrets Manager, ACM and CloudWatch
  logs, with AWS CLI commands checked against aws-cli 2.36.2. No project runs on it
  yet. `infrastructure/README.md` compares the providers to help the owner choose.
- Projects choose a provider: `new-project --infrastructure dokploy|aws` writes
  `infrastructure.provider` in `project.yaml` (default `null`) and refuses a provider
  without a guide. The check rejects a value that is not a lowercase name and warns
  when the core has no guide for it.
- New projects get `docs/infrastructure.md` to record their provider, services, IDs
  and environment variable names, and an Infrastructure section in `AGENTS.md`. The
  release agent reads both.
- To adopt: sync the project, add `infrastructure: { provider: <name> }` to
  `project.yaml`, and copy `template/docs/infrastructure.md` into `docs/`.

## 0.12.0 (2026-11-16)

- GitHub milestones group features, and a Timeline tab draws them (ADR-0007). Cards
  show their milestone, and "Nhóm theo milestone" splits every column into one block
  per milestone (nearest due date first, "Chưa có nhóm" last); the browser remembers
  it.
- The Timeline tab (`#timeline`, `GET /api/timeline`) is a Gantt chart: one bar per
  milestone from its first feature's creation to its due date, filled by its closed
  share, open-ended without a due date and marked when past due with open features.
  Expanding a milestone shows a bar per feature (creation to closing, or today)
  coloured by column; open features without a milestone have their own row. It reads
  every issue in a milestone, closed ones included, so it is not limited to the
  board's 20 latest closed features. `board/timeline.mjs` builds the rows.
- The feature dialog moves a feature into an open milestone or out of it
  (`POST /api/features/<n>/milestone`). Over MCP, `update_feature` takes `milestone`
  (a number, or `null`), `board_overview` lists the milestones and each feature's
  milestone, and `get_feature` returns it.
- `loadBoard` returns `milestones` and each feature's `milestone`, `created` and
  `closed`. The page's `el()` now flattens nested child lists.
- Milestones are still created and dated on GitHub. To adopt: sync and redeploy the
  board; no `project.yaml` change.

## 0.11.0 (2026-11-10)

- The owner's chat can build a feature itself (ADR-0006, from happy-clink's ADR-0010). A
  new MCP tool, `claim_feature(number, suffix?)`, takes a feature in Ready (so G2 still
  decides), sets `agent:chat` or `agent:chat-<suffix>` and the in-progress label, stops
  the orchestrator that had it, leaves a signed comment and returns the rendered
  `WORKFLOW.md` prompt an agent would get, read from the default branch, followed by a
  short section for the chat. That section replaces the workflow's "the coding agent
  never merges": never add `ai_review`, hand off with `human_review`, and once CI is
  green review the diff with `get_pull_request` and merge with `decide approve` (or
  block the feature if CI cannot pass). Orchestrator agents never get it.
- `chat` and `chat-<suffix>` (lowercase letters, digits, dashes; 31 characters in all)
  are reserved agent names that need no token: every chat uses the MCP token.
  `assign_agent` accepts them; `AGENT_TOKENS` and `AGENT_NAME` may not use them. The card
  shows "Chat: `<name>`", and `agent_session`, `message_agent`, `answer_agent` and
  `control_agent` answer that no orchestrator session exists instead of failing with
  "chưa được khai báo".
- No orchestrator takes a chat's feature, the unnamed one included, so chat features do
  not count towards `max_concurrent_agents`, and no AI reviewer (`gates.merge: ai`)
  reviews or merges a chat's pull request: the chat decides it over MCP. Moving a feature away from the unnamed
  orchestrator now stops it at once, as a named one already was.
- A running chat feature whose Agent Workpad has not changed for
  `runtime.chat.stale_hours` hours (default 24) gets a warning on its card and in
  `board_overview` (`warnings`) and `get_feature`. The board only warns.
  `check-project` checks the setting.
- On a Symphony project the board refuses chat names, since Symphony reads only the
  ready label.
- The board image also copies `.project-os/orchestrator/prompt.mjs`. Redeploy the board
  after syncing, and restart the orchestrators so they skip chat features.

## 0.10.0 (2026-11-10)

- An AI reviewer can decide pull requests for the owner. With `gates.merge: ai` in
  `project.yaml`, the coder hands off with the new label `labels.ai_review`
  (`symphony-ai-review`) and the Claude orchestrator starts a separate, read-only
  reviewer session for the head commit. Its verdict is advice; code merges only when
  CI is green at the reviewed SHA and no file matches `review.owner_paths`. Failing CI
  or "revise" sends the feature back to the coder at most `review.max_rounds` times
  (2); everything else goes to the owner with `human_review`. `human_review` or
  `pilot_review` on an issue keeps the decision with the owner. See "AI reviewer" in
  `docs/orchestrator.md` and ADR-0005.
- `gates.merge` defaults to `owner`: projects that do not set it keep today's flow.
- The board counts `ai_review` as "Chờ duyệt", and its review buttons clear it. A merge
  can be pinned to a reviewed SHA (`applyAction(..., { expectSha })`).
- `template/WORKFLOW.md` no longer has the merge TODO: the coder never merges and hands
  off as `gates.merge` says; on rework it reads the latest review feedback. With
  `gates.merge: ai`, `check-project` also requires the prompt to name `labels.ai_review`.
- To adopt: sync, add `labels.ai_review`, `gates.merge: ai` and a `review` block to
  `project.yaml` (see `template/project.yaml`), update the "Handoff and merge" part of
  `WORKFLOW.md` from the template, restart the orchestrators and redeploy the board.

## 0.9.0 (2026-11-10)

- The board can hold a token's fingerprint (`sha256:<64 hex>`) instead of the token, in
  `AGENT_TOKEN`, `AGENT_TOKENS`, `BOARD_MCP_TOKEN` and `BOARD_MCP_TOKENS`. It hashes the
  bearer token of each call and compares fingerprints, so a personal machine's token stays
  on that machine and whoever reads the board's settings cannot use it. Plain tokens work
  as before. See "Tokens that stay on their machine" in `docs/board.md` and ADR-0004.
- `BOARD_MCP_TOKENS=name=value,...` gives each machine's AI its own MCP token, revocable
  on its own; its decisions are signed "AI của `<name>`, qua MCP". The single
  `BOARD_MCP_TOKEN` still works. No MCP token may equal an agent token, compared by
  fingerprint.
- `node .project-os/board/token.mjs` makes a token on the machine that uses it. Its
  `agent` command writes `AGENT_NAME` and `AGENT_TOKEN` into `.env`; `mcp` adds the
  board to Claude Code; `hash` prints the fingerprint of a token already in use. Each
  prints only the fingerprint line for the board. Projects get an npm script,
  `board:token`.
- Redeploy the board after syncing. Orchestrators need no change.

## 0.8.0 (2026-11-10)

- The board is an MCP server at `/mcp` (Streamable HTTP), so the owner's AI can run it:
  read the board and each feature, add ideas, write plans, decide at every gate
  (approve, revise, stop, including squash-merging a pull request), read a pull
  request's diff and checks and review it, give features to agents, and message,
  answer, take over or release their Claude sessions. Thirteen tools; see "The board as
  an MCP server" in `docs/board.md` and ADR-0003.
- It is off until `BOARD_MCP_TOKEN` (32+ characters, different from every agent token)
  is set. The token works only on `/mcp`, and requests with an `Origin` header are
  refused. Decisions made through it say so in their issue comment
  ("AI của chủ dự án, qua MCP").
- Task branches are named `ai/<task>` (and `ai/<issue-identifier>` for Symphony and the
  orchestrator) instead of `codex/...`, in `template/AGENTS.md` and
  `template/WORKFLOW.md`. Projects change the same lines in their own `AGENTS.md` and
  `WORKFLOW.md`; branches already open keep their names.
- Redeploy the board after syncing.

## 0.7.2 (2026-11-09)

- The terminal command now opens the session with Remote Control on, named after the
  project and issue (`claude --resume <id> --remote-control '<project> #<n>'`), so it can
  be followed from claude.ai/code and the Claude app. Sessions the orchestrator runs
  through the Agent SDK do not start Remote Control themselves, even with
  `remoteControlAtStartup`, so this happens when the owner opens the session.
- The command sits under the chat, outside the "Phiên Claude" panel.
- The feature popup is wider (up to 1120 px) and the chat shows more lines.
- Redeploy the board after syncing.

## 0.7.1 (2026-11-09)

- The "Phiên Claude" panel always shows the command that opens the session in a
  terminal (`cd '<workspace>' && claude --resume <id>`) with a copy button, not only
  after "Ngưng chạy, tự tiếp quản". Until then it says to stop Claude before opening
  it, so the two do not write to the session at once. Redeploy the board after syncing.

## 0.7.0 (2026-11-09)

- Several Claude orchestrators can share one board, and the owner gives each feature to
  one of them. The board takes `AGENT_TOKENS=name=token,...`; each orchestrator sets
  `AGENT_NAME` and its own `AGENT_TOKEN`. The "Phiên Claude" panel has an agent picker
  that sets the issue's `agent:<name>` label, and cards show the agent or "Chưa giao
  agent". A named agent takes only its labelled features; moving a feature stops the old
  agent, and the new one starts a new session from the issue and the workpad. See
  "Several agents" in `docs/board.md` and ADR-0002.
- A single `AGENT_TOKEN` with no `AGENT_NAME` works as before: that agent takes the
  features without an `agent:` label.
- The inbox reply names the agent. An orchestrator whose `AGENT_NAME` does not match
  stops instead of acting for another agent.
- Redeploy the board and restart the orchestrators after syncing.

## 0.6.2 (2026-11-09)

- The board's "Phiên Claude" panel reads like a chat app. The owner's messages are
  bubbles on the right; Claude's replies are on the left with their Markdown rendered
  (headings, bold, lists, inline and fenced code, https links), built as DOM nodes so
  agent text cannot inject markup. Tool calls fold into one "N bước" row per run of
  steps, a typing indicator shows while Claude works, and turn results are small notes.
- The send button sits inside the message box. Enter sends, Shift+Enter adds a line,
  and Enter that confirms a Vietnamese IME word does not send.
- "Tiếp quản trong terminal" is now "Ngưng chạy, tự tiếp quản", and hand-back is
  "Trả lại cho Claude". The `claude --resume` command shows only while taken over.
- Redeploy the board after syncing.

## 0.6.1 (2026-11-09)

- The orchestrator's host comes from the environment. `ORCHESTRATOR_HOST` (`mac` or
  `dokploy`) overrides `runtime.host`, and the Dokploy image sets it to `dokploy`, so
  one commit runs on the Mac or on Dokploy without editing `project.yaml`. Keep
  `runtime.host: mac` as the default. Rebuild the orchestrator image after syncing.

## 0.6.0 (2026-11-07)

- A Claude orchestrator: one resumable Claude session per feature, linked to the board.
  Set `runtime.orchestrator: claude` and `runtime.host: mac` or `dokploy`; see
  `docs/orchestrator.md` and ADR-0001 in `docs/decisions/`. Symphony stays the default.
- The board gets a chat panel on every card when `AGENT_TOKEN` is set: the owner talks
  to the feature's session at any stage, answers the agent's questions, allows or denies
  held commands, and can take the session over in a terminal with `claude --resume`.
- The orchestrator only calls out to the board, so a Mac needs no open port.
- `sync-project` copies `orchestrator/` into `.project-os/orchestrator/`.
  `check-project` checks vendored files and `runtime.host` for Claude projects too.
- Redeploy the board after syncing. Without `AGENT_TOKEN` it behaves as before.

## 0.5.0 (2026-11-04)

- The board shows an agent's conversation. A runner saves the session on a
  `board-sessions` branch and links `/#session/<run id>` from the issue; the page sits
  behind the board's login and the card links to it. See "Claude sessions" in
  `docs/board.md`. The board's token needs nothing new. Redeploy the board after syncing.

## 0.4.0 (2026-11-04)

- The board takes images. Paste, drop or choose a PNG, JPEG, GIF or WebP of up to
  5 MB in a new idea or a decision note. Images are stored on a `board-images` branch
  with no shared history, shown on the card, and written into the issue as Markdown.
  The board's token needs nothing new: Contents read/write already covers it.
  Redeploy the board after syncing.
- The repository is public under the MIT license (`LICENSE`). Clone the core
  over HTTPS without a token; projects still vendor `.project-os/` with
  `sync-project`, so nothing changes for existing projects.
- Documentation is in English (README and every file in `docs/`).
- `docs/bootstrap-prompt.md`: a prompt that lets an agent set up a new project
  from an empty git repository.
- `docs/adopt-prompt.md`: the same for a repository that already has code.
- New projects no longer keep `**CORE_VERSION**`, `**PROJECT_NAME**` and
  `**DATE**` in `AGENTS.md`, `WORKFLOW.md` and `memory/state.md`. Prettier had
  rewritten these placeholders to bold, so `new-project` never replaced them; in
  Markdown they now sit in backticks, which Prettier leaves alone.
  `check-project` reports the bold form of a known placeholder, so fix any it
  finds in an existing project by hand.
- `check-project` and `sync-project` ignore line endings when they hash vendored
  files, so a CRLF checkout of the core or of a project no longer reports every
  file as edited locally. Hashes of LF files are unchanged. A project pinned from
  a CRLF core has to run `sync-project` once more.
- `sync-project` writes vendored files with LF and adds `.project-os/** text eol=lf`
  to the project's `.gitattributes`. `new-project` writes LF from a CRLF core.
- `sync-project` pins `core.version` in a CRLF `project.yaml` too.
- The core's own `.gitattributes` checks out LF on every platform.
- `check-project` names files with forward slashes on Windows.

## 0.3.1 (2026-11-01)

- `symphony:probe` sends the pinned `github_api` tool for GitHub projects instead
  of always the Jira tool, matching what Symphony v0.0.3 sends.

## 0.3.0 (2026-10-30)

Features can live in GitHub Issues instead of Jira, as the data source for the
project's own board.

- `tracker.kind: github` in `project.yaml` (with `tracker.repo`) is the default for
  new projects. Symphony v0.0.3 polls open issues of that repo; stages are labels.
- New label `labels.in_progress` (`symphony-in-progress`), added by the agent when
  it starts so the board can tell ready work from running work.
- `symphony/check.mjs` checks either tracker; `--live` for GitHub reads the
  repository, its labels and the open-issue poll without writing.
- `symphony:service install` copies only `GITHUB_TOKEN` for GitHub projects.
- Template `WORKFLOW.md` uses GitHub issues: workpad comment, review hand-off by
  label, PR body starts with `Closes #N`. `new-project` no longer takes
  `--tracker-key`.
- Jira projects keep working unchanged until they migrate.
- New `board/` module: the owner's feature board (zero-dependency Node server
  and page, password login). Columns follow the gates; buttons approve, ask for
  changes or stop, and leave a comment on the issue; approving a review merges
  the PR at the shown head. Deployed from `.project-os/board/Dockerfile`; see
  `docs/board.md`.
- `symphony/migrate-jira.mjs` (`npm run symphony:migrate-jira`): one-time,
  dry-run-first move of a Jira project's open tickets into GitHub issues with
  stage labels, roadmap priority, comments and blockers; done tickets go to
  `docs/jira-archive.md`. See `docs/migrate-from-jira.md`.
- `sync-project` now vendors every core module (`symphony/`, `board/`) under
  `.project-os/<module>/`.

## 0.2.0 (2026-10-30)

Symphony becomes part of the core instead of living in each project.

- Move the Symphony scripts and their tests from good-ideas into `symphony/`.
  Service name, credential directory, tracker key, agent limits, setup and
  verify commands now come from `project.yaml` instead of being hard-coded.
- Add `scripts/sync-project.mjs`: copies `symphony/` into a project's
  `.project-os/symphony/`, records hashes in `.project-os/core.json` and pins
  `core.version`. `new-project` runs it.
- `check-project` now parses YAML, fails on locally edited or out-of-date
  vendored files, and checks `WORKFLOW.md` against the contract.
- Template: `package.json` with the `symphony:*` scripts, `.gitignore`, the
  archive hook and `node .project-os/symphony/codex.mjs` in `WORKFLOW.md`,
  `runtime.setup_command` and `runtime.verify_command` in `project.yaml`.
- Requires Node 22.18 or newer and the `yaml` package.

## 0.1.0 (2026-10-29)

First version, extracted from the agent workflow in good-ideas at `8574f71`.

- Agent role contracts: strategist, planner, coder, reviewer, release, marketer, analyst, librarian.
- Four human gates and the tracker label mapping, with good-ideas label names as defaults.
- Project template: `project.yaml`, `AGENTS.md`, Symphony `WORKFLOW.md`, memory layout, ticket template, brand file.
- Agent delivery playbook from the good-ideas Symphony pilot.
- `scripts/new-project.mjs` and `scripts/check-project.mjs`, with tests.
