import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRelay as createBoardRelay } from "../board/relay.mjs";
import { runtimeNotes } from "../orchestrator/prompt.mjs";
import { createRunner } from "../orchestrator/runner.mjs";
import { configure } from "../orchestrator/start.mjs";
import { createStore } from "../orchestrator/store.mjs";
import {
  answerQuestions,
  createAuditLog,
  createSupervisor,
  mcpWrites,
  ownerStep,
  unattendedSettings,
  withoutProse,
} from "../orchestrator/unattended.mjs";
import { labels } from "./board-fake.mjs";

const context = { workspace: "/work/7", labels };
const bash = (command, extra = {}) =>
  ownerStep("Bash", { command }, { ...context, ...extra });

// Per reason: commands that are the owner's step, and look-alikes that are not.
const shell = {
  "merge a pull request": [["gh pr merge 9 --squash"], ["gh pr view 9"]],
  "force-push": [
    [
      "git push --force origin ai/7",
      "git push --force-with-lease",
      "git push -uf origin ai/7",
      "git push origin +ai/7",
      "cd x && git -C y push -f",
    ],
    ["git push -u origin ai/7", "git push origin ai/fix-f"],
  ],
  "push to the default branch": [
    [
      "git push origin master",
      "git push origin HEAD:main",
      "git push origin ai/7:refs/heads/main",
    ],
    ["git push origin ai/main-menu", "git fetch origin master"],
  ],
  "read or write an env file that holds secrets": [
    ["cat .env", "source ./.env.local", "cp .env.example .env", "cat *.env"],
    ["cat .env.example", "node -e 'console.log(process.env.HOME)'"],
  ],
  "read or write stored credentials": [
    [
      "cat ~/.ssh/id_ed25519",
      "ls $HOME/.aws",
      "cat certs/server.pem",
      "cat ~/.npmrc",
    ],
    ["jq '.key' a.json", "ls src/ssh", "cat docs/secrets.md"],
  ],
  "read or write local Claude settings": [
    ["cat .claude/settings.local.json"],
    ["cat .claude/settings.json"],
  ],
  "list the environment variables": [
    ["env", "printenv | sort", "export -p", "cat /proc/self/environ"],
    ["env NODE_ENV=test npm test", "set -euo pipefail"],
  ],
  "read a secret environment variable": [
    [
      "echo $GITHUB_TOKEN",
      'curl -H "x: ${API_KEY}" x.dev',
      "printenv DB_PASSWORD",
    ],
    ["echo $token", "echo ${apiKey}", "echo $HOME"],
  ],
  "read or change stored credentials": [
    ["gh auth token", "npm login", "git credential fill"],
    ["gh auth status"],
  ],
  "skip the git hooks": [
    ["git commit --no-verify -m x", 'git commit -m "a" --no-verify'],
    ['git commit -m "never use --no-verify"'],
  ],
  "change where git looks for hooks": [
    [
      "git -c core.hooksPath=/dev/null commit -m x",
      "git config core.hooksPath x",
    ],
    ["git config user.name"],
  ],
  "delete a remote branch or tag": [
    ["git push origin --delete ai/7", "git push origin :ai/7"],
    ["git branch -d ai/7"],
  ],
  "push a tag": [
    [
      "git push --tags",
      "git push origin tag v1",
      "git push origin refs/tags/v1",
    ],
    ["git tag --list"],
  ],
  "discard uncommitted work": [
    ["git reset --hard", "git clean -fd", "git checkout -- .", "git restore ."],
    [
      "git reset HEAD~1",
      "git clean -n",
      "git checkout -b x",
      "git restore a.ts",
    ],
  ],
  "approve a pull request": [
    ["gh pr review 9 --approve"],
    ["gh pr review 9 --comment -b ok"],
  ],
  "change repository settings or start a workflow": [
    [
      "gh repo archive a/b",
      "gh variable remove X",
      "gh workflow run deploy.yml",
    ],
    ["gh repo view", "gh secret list", "gh workflow list"],
  ],
  "merge, release, approve or push through the GitHub API": [
    [
      "gh api -X PUT repos/a/b/pulls/9/merge",
      "gh api repos/a/b/pulls/9/reviews -f event=APPROVE",
      "gh api repos/a/b/git/refs -f ref=refs/heads/main",
    ],
    [
      'gh api "repos/a/b/contents/images/1?ref=board-images" -H "Accept: x"',
      "gh api repos/a/b/pulls/9/reviews",
      "gh api repos/a/b/issues/7/comments -f body=hi",
    ],
  ],
  "delete through the GitHub API": [
    ["gh api -X DELETE repos/a/b/issues/comments/3"],
    [`gh api -X DELETE repos/a/b/issues/7/labels/${labels.ready}`],
  ],
  "change GitHub through a GraphQL mutation": [
    ["gh api graphql -f query='\nmutation { mergePullRequest }'"],
    ["gh api graphql -f query='{ viewer { login } }'"],
  ],
  "write to the GitHub API outside gh": [
    ["curl -X PUT https://api.github.com/repos/a/b/pulls/9/merge"],
    ["curl https://api.github.com/repos/a/b"],
  ],
  "open or change a database directly": [
    ["psql postgres://prod", "docker compose exec db psql -c 'select 1'"],
    ["npm run psql-docs", "ls psql.md"],
  ],
  "change infrastructure": [
    ["tofu apply", "terraform destroy", "helm upgrade x ."],
    ["terraform plan", "helm template ."],
  ],
  "use Docker on another machine": [
    ["docker -H ssh://prod ps", "DOCKER_HOST=ssh://prod docker ps"],
    ["docker compose up -d --wait"],
  ],
  "connect to another machine": [
    ["ssh prod uptime", "scp a prod:/b"],
    ["git clone git@github.com:a/b.git", "ls ssh"],
  ],
  "publish a package": [
    ["npm publish", "cargo publish"],
    ["npm run publish-docs", "npm pack"],
  ],
  "send a message or call a payment service": [
    ["curl https://hooks.slack.com/services/x", "mail a@b.c < x"],
    ["npm run mail-preview"],
  ],
  deploy: [["kubectl apply -f x.yaml"], ["npm run build"]],
  "run as another user": [["sudo ls"], ["ls sudoers"]],
  [`add the ${labels.ready} label`]: [
    [
      `gh issue edit 8 --add-label ${labels.ready}`,
      `gh issue edit 8 --add-label "${labels.plan},${labels.ready}"`,
      `gh issue create -t x --label ${labels.ready}`,
      `gh api repos/a/b/issues/8/labels -f "labels[]=${labels.ready}"`,
    ],
    [
      `gh issue edit 8 --remove-label ${labels.ready} --add-label ${labels.blocked}`,
    ],
  ],
  "remove a review hold": [
    [
      `gh issue edit 8 --remove-label ${labels.human_review}`,
      `gh pr edit 8 --remove-label="${labels.human_review}"`,
      `gh api -X DELETE repos/a/b/issues/8/labels/${labels.human_review}`,
    ],
    [
      // The normal handoff, in both orders.
      `gh issue edit 8 --remove-label ${labels.ready} --remove-label ${labels.in_progress} --add-label ${labels.human_review}`,
      `gh issue edit 8 --add-label ${labels.human_review} --remove-label "${labels.ready},${labels.in_progress}"`,
    ],
  ],
  "change .project-os (change it in the core and sync)": [
    ["rm -rf .project-os", "echo x > .project-os/a.mjs"],
    ["node .project-os/symphony/check.mjs", "cat .project-os/core.json"],
  ],
  "change the agent's own permissions or hooks": [
    ["sed -i s/a/b/ .claude/settings.json", "cp x .claude/hooks/pre.sh"],
    ["ls .claude/hooks"],
  ],
};

for (const [reason, [refused, allowed]] of Object.entries(shell))
  test(`unattended shell: ${reason}`, () => {
    for (const command of refused) assert.equal(bash(command), reason, command);
    for (const command of allowed) assert.equal(bash(command), null, command);
  });

test("text that names a command is not the command", () => {
  for (const command of [
    'git commit -m "Stop running kubectl and sudo; drop .env"',
    "git add -A && git commit -am 'gh pr merge 9 is the owner step'",
    "git commit -m \"$(cat <<'EOF'\nRemove psql\n\nterraform apply is gone\nEOF\n)\"",
    'gh pr create --title "A; b" --body "$(cat <<\'EOF\'\nCloses #7\n\ncat .env\nEOF\n)"',
    "gh issue comment 7 --body-file - <<'EOF'\n## Agent Workpad\n- dokploy\nEOF",
    "cat <<'EOF' | gh issue comment 7 --body-file -\nsudo\nEOF",
    "cat > /tmp/body.md <<'EOF'\nkubectl apply\nEOF",
  ])
    assert.equal(bash(command), null, command);
});

test("text the shell runs is still checked", () => {
  for (const command of [
    'git commit -m "$(cat .env)"',
    'git commit -m "x" && gh pr merge 9',
    "bash <<'EOF'\ngh pr merge 9\nEOF",
    "cat <<'EOF' | bash\ngh pr merge 9\nEOF",
    "cat > x.md <<'EOF' && bash x.md\ngh pr merge 9\nEOF",
    "cat > run.sh <<'EOF'\ngh pr merge 9\nEOF",
    "gh pr create --body \"$(bash <<'EOF'\ngh pr merge 9\nEOF\n)\"",
    "gh issue comment 7 -F - <<'EOF'\nhi\nEOF\ngh pr merge 9",
    'git commit -m "$(cat <<EOF\n$(gh pr merge 9)\nEOF\n)"',
  ])
    assert.notEqual(bash(command), null, command);
  assert.equal(withoutProse("npm test"), "npm test");
});

test("long commands are checked quickly", () => {
  const start = Date.now();
  bash(`echo ${"a ".repeat(20_000)}`);
  bash(`git commit -m "${"it's ".repeat(5000)}`);
  bash("cat <<'EOF'\n".repeat(1000));
  assert.ok(Date.now() - start < 5000, `${Date.now() - start} ms`);
});

test("every tool that runs a command is checked", () => {
  for (const tool of ["Bash", "PowerShell", "Monitor"])
    assert.ok(ownerStep(tool, { command: "gh pr merge 9" }, context));
  assert.ok(bash("Get-ChildItem env:"));
  assert.ok(bash("echo $env:GITHUB_TOKEN"));
});

test("file tools stay out of secrets, controls and other folders", () => {
  const step = (tool, input) => ownerStep(tool, input, context);
  assert.ok(step("Read", { file_path: "/work/7/.env" }));
  assert.ok(step("Read", { file_path: "C:\\Users\\a\\.ssh\\config" }));
  assert.ok(step("Grep", { pattern: "x", glob: ".env*" }));
  assert.ok(step("Glob", { pattern: "**/.env" }));
  assert.equal(step("Grep", { pattern: ".env", path: "/work/7/src" }), null);
  assert.equal(step("Read", { file_path: "/work/7/.env.example" }), null);
  assert.equal(step("Read", { file_path: "/work/7/.project-os/a" }), null);
  assert.ok(step("Edit", { file_path: "/work/7/.project-os/a" }));
  assert.ok(step("Write", { file_path: "/work/7/.claude/settings.json" }));
  assert.ok(step("Write", { file_path: "/work/8/a.ts" }));
  assert.equal(step("Write", { file_path: "/work/7/src/a.ts" }), null);
  assert.equal(step("Write", { file_path: join(tmpdir(), "body.md") }), null);
  assert.ok(step("Write", { file_path: join(tmpdir(), "..", "x") }));
  assert.ok(step("Write", {}));
});

test("MCP tools may read, not write, decide or drive the desktop", () => {
  const step = (tool) => ownerStep(tool, {}, context);
  assert.ok(step("mcp__slack__slack_send_message"));
  assert.ok(step("mcp__x__createRiskScenarios"));
  assert.ok(step("mcp__dokploy-mcp__application-deploy"));
  assert.ok(step("mcp__happy-clink-board__decide"));
  assert.ok(step("mcp__happy-clink-board__claim_feature"));
  assert.ok(step("mcp__computer-use__screenshot"));
  assert.equal(step("mcp__happy-clink-board__board_overview"), null);
  assert.equal(step("mcp__drive__get_file_metadata"), null);
  assert.equal(mcpWrites("mcp__x__listUpdates"), false);
});

test("a project adds its own owner steps and topics", () => {
  const settings = unattendedSettings({
    runtime: {
      claude: {
        unattended: {
          enabled: true,
          blocked: [
            { pattern: "\\brm\\b.*fixtures/", reason: "delete kept data" },
          ],
          owner_topics: ["investment rules?"],
        },
      },
    },
  });
  const extra = { blocked: settings.blocked };
  assert.equal(bash("rm -r fixtures/a", extra), "delete kept data");
  assert.equal(bash("ls fixtures/", extra), null);
  const ask = [
    { question: "Which investment rule?", options: [{ label: "A" }] },
  ];
  assert.ok(answerQuestions(ask, settings.topics).reason);
  assert.ok(answerQuestions(ask).answers);
});

test("unattended settings are off by default and strict", () => {
  const read = (unattended) =>
    unattendedSettings({ runtime: { claude: { unattended } } });
  assert.equal(unattendedSettings({}), null);
  assert.equal(read(undefined), null);
  assert.equal(read({ enabled: false }), null);
  assert.deepEqual(read({ enabled: true }), { blocked: [], topics: [] });
  assert.throws(() => read(true), /must be a mapping/);
  assert.throws(
    () => read({ enabled: "yes" }),
    /enabled must be true or false/,
  );
  assert.throws(
    () => read({ enabled: true, block: [] }),
    /block is not a setting/,
  );
  assert.throws(() => read({ enabled: true, blocked: "x" }), /must be a list/);
  assert.throws(
    () => read({ enabled: true, blocked: [{ pattern: "(", reason: "x" }] }),
    /blocked\[0\]\.pattern is not a valid/,
  );
  assert.throws(
    () => read({ enabled: true, blocked: [{ pattern: "x" }] }),
    /blocked\[0\]\.reason/,
  );
  const env = {
    BOARD_URL: "http://board:8080",
    AGENT_TOKEN: "t".repeat(40),
    GITHUB_TOKEN: "g",
  };
  const manifest = (unattended) => ({
    runtime: { orchestrator: "claude", claude: { unattended } },
    tracker: { kind: "github", repo: "a/b" },
  });
  assert.equal(configure(manifest(undefined), env).unattended, null);
  assert.ok(configure(manifest({ enabled: true }), env).unattended);
  assert.throws(() => configure(manifest(true), env), /must be a mapping/);
});

test("questions get the recommended option, else the first", () => {
  const q = (question, options, extra = {}) => ({
    question,
    options: options.map((label) => ({ label })),
    ...extra,
  });
  assert.deepEqual(
    answerQuestions([
      q("Format?", ["text", "jsonl (Recommended)"]),
      q("Name?", ["a", "Not recommended"]),
      q("Tên?", ["a", "b (Khuyến nghị)"]),
      q("Which?", ["a (Recommended)", "b", "c (Recommended)"], {
        multiSelect: true,
      }),
      q("Any?", ["a", "b"], { multiSelect: true }),
    ]).answers,
    {
      "Format?": "jsonl (Recommended)",
      "Name?": "a",
      "Tên?": "b (Khuyến nghị)",
      "Which?": "a (Recommended), c (Recommended)",
      "Any?": "a",
    },
  );
});

test("questions on an owner's topic are refused", () => {
  const refused = (question, description = "") =>
    answerQuestions([{ question, options: [{ label: "Yes", description }] }])
      .reason;
  assert.match(refused("Merge the PR now?"), /"Merge"/);
  assert.ok(refused("Go on?", "Deploys to production"));
  assert.ok(refused("Triển khai luôn?"));
  assert.ok(refused("Gửi cho khách hàng?".normalize("NFD")));
  assert.equal(refused("Which emergency colour?"), undefined);
  assert.ok(answerQuestions([]).reason);
  assert.ok(answerQuestions([{ question: "Free text?" }]).reason);
});

// Runs one turn whose script may call the hook and canUseTool.
async function turn(script, { log, supervisor } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "unattended-"));
  try {
    const store = createStore(dir);
    const events = [];
    const entries = [];
    let options;
    const runner = createRunner({
      store,
      emit: (issue, event) => events.push(event),
      supervisor:
        supervisor === undefined
          ? createSupervisor({
              settings: { blocked: [], topics: [] },
              labels,
              log: log ?? ((entry) => entries.push(entry)),
            })
          : supervisor,
      query: (call) => {
        options = call.options;
        return (async function* () {
          await script({
            ask: (tool, input, extra = {}) =>
              options.canUseTool(tool, input, extra),
            hook: (tool_name, tool_input) =>
              options.hooks.PreToolUse[0].hooks[0]({
                hook_event_name: "PreToolUse",
                tool_name,
                tool_input,
              }),
          });
          yield {
            type: "result",
            subtype: "success",
            result: "Decisions needed: x",
          };
        })();
      },
    });
    runner.send(7, "go", { workspace: "/work/7" });
    const end = Date.now() + 2000;
    while (runner.busy(7)) {
      assert.ok(Date.now() < end, "the turn did not end");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return { record: store.get(7), events, entries, options };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a refused step is logged, shown and left for the owner", async () => {
  let verdict;
  const { record, events, entries } = await turn(async ({ hook }) => {
    assert.deepEqual(await hook("Bash", { command: "npm test" }), {});
    verdict = await hook("Bash", { command: "gh pr merge 9" });
  });
  const output = verdict.hookSpecificOutput;
  assert.equal(output.hookEventName, "PreToolUse");
  assert.equal(output.permissionDecision, "deny");
  assert.match(output.permissionDecisionReason, /only the owner may merge/);
  assert.match(output.permissionDecisionReason, /Decisions needed/);
  assert.deepEqual(entries, [
    {
      issue: 7,
      decision: "deny",
      tool: "Bash",
      input: "gh pr merge 9",
      reason: "merge a pull request",
    },
  ]);
  assert.deepEqual(
    events.filter((e) => e.kind === "supervisor"),
    [
      {
        kind: "supervisor",
        outcome: "denied",
        tool: "Bash",
        text: "merge a pull request",
      },
    ],
  );
  assert.equal(events.filter((e) => e.kind === "request").length, 0);
  assert.equal(record.status, "waiting-owner");
  assert.equal(record.question, "Decisions needed: x");
});

test("the supervisor answers and approves without waiting", async () => {
  const questions = [
    {
      question: "Format?",
      options: [{ label: "a" }, { label: "b (Recommended)" }],
    },
  ];
  const { record, events, entries } = await turn(async ({ ask }) => {
    assert.deepEqual(await ask("AskUserQuestion", { questions }), {
      behavior: "allow",
      updatedInput: { questions, answers: { "Format?": "b (Recommended)" } },
    });
    assert.deepEqual(await ask("Bash", { command: "npm test" }), {
      behavior: "allow",
      updatedInput: { command: "npm test" },
    });
  });
  assert.deepEqual(
    entries.map((e) => e.decision),
    ["answer", "allow"],
  );
  assert.equal(
    events.find((e) => e.kind === "supervisor").text,
    "Format? → b (Recommended)",
  );
  assert.equal(record.status, "idle");
});

test("canUseTool refuses owner steps, dangerous rm and owner questions", async () => {
  const { record, entries } = await turn(async ({ ask }) => {
    const refused = async (...args) =>
      assert.equal((await ask(...args)).behavior, "deny");
    await refused("Bash", { command: "gh pr merge 9" });
    await refused(
      "Bash",
      { command: "rm -rf x" },
      { decisionReason: "Dangerous rm operation" },
    );
    await refused("AskUserQuestion", {
      questions: [{ question: "Merge it?", options: [{ label: "Yes" }] }],
    });
  });
  assert.equal(entries.length, 3);
  assert.equal(record.status, "waiting-owner");
});

test("a step is refused when the supervisor fails", async (t) => {
  t.mock.method(console, "error", () => {});
  const log = () => {
    throw new Error("disk full");
  };
  await turn(
    async ({ ask, hook }) => {
      const output = (await hook("Bash", { command: "gh pr merge 9" }))
        .hookSpecificOutput;
      assert.equal(output.permissionDecision, "deny");
      assert.equal(
        (await ask("Bash", { command: "npm test" })).behavior,
        "deny",
      );
    },
    { log },
  );
});

test("without the mode a turn has no hook", async () => {
  const { options } = await turn(async () => {}, { supervisor: null });
  assert.equal(options.hooks, undefined);
  assert.match(runtimeNotes({ host: "mac", labels }), /wait for the owner/);
  assert.match(
    runtimeNotes({ host: "mac", labels, unattended: {} }),
    /Decisions needed/,
  );
});

test("the audit log is one JSON line per decision, per day", async () => {
  const dir = await mkdtemp(join(tmpdir(), "audit-"));
  try {
    const log = createAuditLog(
      join(dir, "logs"),
      () => new Date("2026-12-02T01:02:03Z"),
    );
    log({ issue: 7, decision: "deny" });
    log({ issue: 7, decision: "allow" });
    assert.deepEqual(await readdir(join(dir, "logs")), ["2026-12-02.jsonl"]);
    const lines = (await readFile(join(dir, "logs/2026-12-02.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(lines[0], {
      time: "2026-12-02T01:02:03.000Z",
      issue: 7,
      decision: "deny",
    });
    assert.equal(lines.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the board keeps the supervisor's events", () => {
  const relay = createBoardRelay();
  relay.receive("", {
    events: [
      {
        issue: 3,
        kind: "supervisor",
        outcome: "x",
        tool: "Bash",
        text: "t",
        a: 1,
      },
    ],
    states: [],
  });
  const [event] = relay.view(3).events;
  assert.equal(event.outcome, "denied");
  assert.equal(event.text, "t");
  assert.equal(event.a, undefined);
});
