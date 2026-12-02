import { appendFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { decide, describe } from "./policy.mjs";

// Unattended mode (runtime.claude.unattended.enabled, ADR-0008): nobody is at the
// board, so nothing waits for an answer. Steps only the owner may take are refused
// at once, questions get the option the agent recommends, and every decision goes
// to an audit log. The rules match command text: they stop an agent that follows
// its instructions from taking an owner's step, not a script written to hide one.

// ---------------------------------------------------------------------------
// Building blocks

// Start of a path token, and the end of a path component.
const T = String.raw`(?:^|[\s'"\x60=(:*<>\\/])`;
const E = String.raw`(?=$|[\s'"\x60;|&)<>,\\/*])`;
// The rest of one command, without crossing a separator.
const S = String.raw`[^|;&\n]*`;
// The same, stepping over quoted strings.
const Q = String.raw`(?:[^|;&\n'"]|'[^']*'|"[^"]*")*`;
// Where a command starts, after any VAR=value.
const CMD = String.raw`(?:^\s*|[|;&\n(]\s*)(?:\w+=\S*\s+)*`;
const GIT = String.raw`${CMD}git(?:\s+(?:-[Cc]\s+\S+|--[\w-]+(?:=\S+)?))*\s+`;
const WRITE_METHOD = String.raw`(?:-X|--request|--method)[\s=]*["']?(?:POST|PUT|PATCH|DELETE)\b`;
const SECRET = String.raw`(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)`;

const re = (source, flags = "i") => new RegExp(source, flags);
const escape = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const secretFiles = [
  [
    re(
      String.raw`${T}\.env(?!\.(?:example|sample|template)${E})(?:\.[\w-]+)*${E}`,
    ),
    "read or write an env file that holds secrets",
  ],
  [
    re(
      String.raw`${T}(?:\.(?:aws|ssh|gnupg|kube|azure)|\.config[\\/](?:gh|gcloud)|\.docker[\\/]config\.json|\.npmrc|\.netrc|\.git-credentials|\.pgpass|id_(?:rsa|ed25519|ecdsa)|[\w-][\w.-]*\.(?:pem|p12|pfx|key)|credentials\.json)${E}|${T}secrets?[\\/]`,
    ),
    "read or write stored credentials",
  ],
  [
    re(String.raw`${T}\.claude[\\/]settings\.local\.json${E}`),
    "read or write local Claude settings",
  ],
];

// Files that decide what the agent itself may do.
const controlFiles = [
  [
    re(String.raw`${T}\.project-os(?=$|[\s'"\\/])`),
    "change .project-os (change it in the core and sync)",
  ],
  [
    re(
      String.raw`${T}\.claude[\\/](?:settings[\w.]*\.json|hooks(?=$|[\s'"\\/]))`,
    ),
    "change the agent's own permissions or hooks",
  ],
];

const shellRules = [
  ...secretFiles,

  // Secrets in the environment. Lower-case names are ordinary shell variables.
  [
    re(
      String.raw`${CMD}(?:(?:printenv|env|set|export\s+-p|declare\s+-x)\s*(?=$|[|;&\n)>])|(?:Get-ChildItem|gci|dir|ls)\s+env:)|/proc/[^/\s]+/environ`,
    ),
    "list the environment variables",
  ],
  [
    re(String.raw`\$\{?[A-Z0-9_]*${SECRET}[A-Z0-9_]*(?![a-z0-9_])`, ""),
    "read a secret environment variable",
  ],
  [
    re(String.raw`\$env:\w*${SECRET}|\bprintenv\s+\w*${SECRET}`),
    "read a secret environment variable",
  ],
  [
    re(
      String.raw`${CMD}(?:gh\s+auth\s+(?!status\b)\w|git\s+credential|aws\s+configure|(?:npm|pnpm|yarn)\s+(?:login|logout|token|adduser)\b|gcloud\s+auth\b|docker\s+login\b)`,
    ),
    "read or change stored credentials",
  ],

  // Git. Each feature has its own clone, so local branches and the stash are the
  // agent's; discarding changes is not, because the owner may have taken over.
  [re(String.raw`${GIT}${Q}\s--no-verify\b`), "skip the git hooks"],
  [
    re(String.raw`${CMD}git\s${Q}core\.hooksPath`),
    "change where git looks for hooks",
  ],
  [
    re(
      String.raw`${GIT}push\b${S}\s(?:-[a-zA-Z]*f[a-zA-Z]*\b|\+\S|--mirror\b)`,
    ),
    "force-push",
  ],
  [
    re(
      String.raw`${GIT}push\b${S}\s(?:\S*:)?(?:refs/heads/)?(?:master|main)(?=$|[\s;|&])`,
    ),
    "push to the default branch",
  ],
  [
    re(String.raw`${GIT}push\b${S}\s(?:--delete\b|-d\b|:\S)`),
    "delete a remote branch or tag",
  ],
  [
    re(
      String.raw`${GIT}push\b${S}(?:\s--(?:follow-)?tags\b|\stag\s|refs/tags/)`,
    ),
    "push a tag",
  ],
  [
    re(
      String.raw`${GIT}(?:reset\b${S}\s--hard\b|clean\b${S}\s(?:-[a-zA-Z]*f|--force\b)|(?:checkout|restore)\b${S}\s\.(?=$|[\s;|&)]))`,
    ),
    "discard uncommitted work",
  ],

  // GitHub
  [
    re(String.raw`${CMD}gh\s+pr\s+review\b${S}\s(?:--approve\b|-a\b)`),
    "approve a pull request",
  ],
  [
    re(
      String.raw`${CMD}gh\s+(?:repo\s+(?:archive|rename|edit|delete)\b|(?:secret|variable|ruleset)\s+(?!list\b|view\b|check\b)\w|workflow\s+(?:run|enable|disable)\b)`,
    ),
    "change repository settings or start a workflow",
  ],
  [
    re(
      String.raw`${CMD}gh\s+api\b(?=${S}(?:/merges?\b|/releases\b|/git/refs|/dispatches\b|/reviews\b|/contents/|/actions/))(?=${S}(?:${WRITE_METHOD}|\s(?:-f|-F|--field|--raw-field|--input)\b))`,
    ),
    "merge, release, approve or push through the GitHub API",
  ],
  [
    re(
      String.raw`${CMD}gh\s+api\b(?!${S}/issues/\d+/labels/)(?=${S}(?:-X|--method)[\s=]*["']?DELETE\b)`,
    ),
    "delete through the GitHub API",
  ],
  [
    // A GraphQL query may span lines inside its quotes.
    /\bgh\s+api\s+graphql\b[\s\S]*\bmutation\b/i,
    "change GitHub through a GraphQL mutation",
  ],
  [
    re(
      String.raw`\b(?:curl|wget)\b(?=${S}api\.github\.com)(?=${S}(?:${WRITE_METHOD}|\s(?:-d|--data[\w-]*|--json|--post-data)\b))`,
    ),
    "write to the GitHub API outside gh",
  ],

  // Production and other machines
  [
    re(
      String.raw`(?:^|[\s'"\\/])(?:psql|pg_restore|dropdb|createdb)(?:\.exe)?(?=$|[\s'";|&)])`,
    ),
    "open or change a database directly",
  ],
  [
    re(
      String.raw`${CMD}(?:(?:terraform|tofu)\s+(?:apply|destroy|import|state\s+(?:rm|mv|push))|helm\s+(?:install|upgrade|uninstall|rollback))\b`,
    ),
    "change infrastructure",
  ],
  [
    re(
      String.raw`\bDOCKER_HOST\s*=\s*\S*(?:ssh|tcp)://|\bdocker\s+(?:-H|--host|--context)\b|\bdocker\s+context\s+use\b`,
    ),
    "use Docker on another machine",
  ],
  [re(String.raw`${CMD}(?:ssh|scp|sftp)\s`), "connect to another machine"],
  [
    re(
      String.raw`${CMD}(?:(?:npm|pnpm|yarn|cargo)\s+publish|twine\s+upload)\b`,
    ),
    "publish a package",
  ],

  // Messages and money
  [
    re(
      String.raw`\bSend-MailMessage\b|${CMD}(?:sendmail|mailx?|mutt)\s|hooks\.slack\.com|slack\.com/api/chat\.|discord(?:app)?\.com/api/webhooks|api\.telegram\.org/bot|api\.sendgrid\.com|api\.mailgun\.net|api\.stripe\.com`,
    ),
    "send a message or call a payment service",
  ],
];

const shellWrites = re(
  String.raw`>|\bsed\s+(?:-\w+\s+)*-i|\b(?:tee|cp|mv|rm|rmdir|ln|chmod|truncate|Set-Content|Add-Content|Out-File|Copy-Item|Move-Item|Remove-Item)\b|\bgit\s+(?:rm|mv)\b`,
);

// Labels that carry the owner's gates: only the owner adds `ready` or removes a
// review hold. Handing off (removing `ready`, adding a hold) stays allowed.
function labelRules(labels) {
  const names = (...keys) =>
    keys
      .map((key) => labels[key])
      .filter(Boolean)
      .map(escape)
      .join("|");
  const ready = names("ready");
  const holds = names("human_review", "pilot_review");
  const value = (label) =>
    String.raw`[\s=]+(?:"[^"]*?|'[^']*?|[^\s"']*?)(?<![\w-])(?:${label})(?![\w-])`;
  const rules = [];
  if (ready)
    rules.push(
      [
        re(
          String.raw`${CMD}gh\s+(?:issue|pr)\s+(?:edit|create)\b${Q}\s(?:--add-label|--label|-l)${value(ready)}`,
        ),
        `add the ${labels.ready} label`,
      ],
      [
        re(
          String.raw`${CMD}gh\s+api\b(?=${S}/(?:labels|issues)\b)(?=${S}\s(?:-f|-F|--field|--raw-field)\b${S}(?<![\w-])(?:${ready})(?![\w-]))`,
        ),
        `add the ${labels.ready} label`,
      ],
    );
  if (holds)
    rules.push(
      [
        re(
          String.raw`${CMD}gh\s+(?:issue|pr)\s+edit\b${Q}\s--remove-label${value(holds)}`,
        ),
        "remove a review hold",
      ],
      [
        re(
          String.raw`${CMD}gh\s+api\b(?=${S}(?:-X|--method)[\s=]*["']?DELETE\b)${S}/labels/(?:${holds})(?![\w-])`,
        ),
        "remove a review hold",
      ],
    );
  return rules;
}

// ---------------------------------------------------------------------------
// Prose: commit messages, pull request bodies and Markdown files may name a
// blocked command ("stop running kubectl") without running it.

const GH_TEXT = String.raw`gh\s+(?:pr|issue)\s+(?:create|edit|comment|review)\b`;
const PROSE = String.raw`(?:git(?:\s+-C\s+\S+)?\s+commit\b|${GH_TEXT})`;
const proseHeredoc = re(
  String.raw`(${CMD})((?:${PROSE}|cat\b)[^\n]*?<<-?\s*(['"])(\w+)\3[^\n]*)\n[\s\S]*?\n[ \t]*\4(?=$|[\s)"])`,
  "gi",
);
const proseCommand = re(String.raw`${CMD}${PROSE}${Q}`, "gi");
const ghReader = re(String.raw`\|\s*${GH_TEXT}`);
// A double-quoted string is prose only if the shell runs nothing inside it.
const plainString = String.raw`(?:'[^']*'|"(?:[^"\\$\x60]|\\.)*")`;
const plainStrings = re(plainString, "g");
const proseFlag = re(
  String.raw`(\s(?:-[a-z]*m|--message|-b|--body|-t|--title)[\s=]+)${plainString}`,
  "g",
);

export function withoutProse(command) {
  return command
    .replace(proseHeredoc, (all, start, opener) => {
      // The text must go to the command itself, to `$(cat <<'EOF'`, to gh through
      // a pipe or to a Markdown file, and nothing else on the line may run it.
      const toGh = ghReader.test(opener);
      const line = opener
        .replace(/\$\(\s*cat\s*(?=<<)/, "")
        .replace(plainStrings, "")
        .replace(ghReader, "");
      if (/\$\(|`|<\(|[|;&]/.test(line)) return all;
      const toMarkdown = />\s*["']?[\w./~-]+\.md\b/i.test(opener);
      if (/^cat\b/i.test(opener) && !toGh && !toMarkdown) return all;
      return `${start}${opener}`;
    })
    .replace(proseCommand, (part) => part.replace(proseFlag, "$1''"));
}

// ---------------------------------------------------------------------------
// MCP tools

const desktopTools =
  /^mcp__(?:Windows-MCP|computer-use|claude-in-chrome|remote-devices)__/i;
const boardGates =
  /^mcp__.*board__(?:decide|answer_agent|control_agent|assign_agent|review_pull_request|claim_feature|message_agent)$/;
const readVerbs = new Set(
  "get list read search fetch query find lookup check count export download describe show view preview inspect validate".split(
    " ",
  ),
);
const writeVerbs = new Set(
  (
    "create delete remove update set save add send schedule share trash submit approve reject deploy redeploy start stop " +
    "restart reload merge publish post upload invite complete deactivate reactivate link unlink modify edit move kill drop " +
    "clear clean import run trigger rerun assign write insert append copy rename duplicate cancel disconnect connect grant " +
    "revoke transfer pay refund charge execute apply archive"
  ).split(" "),
);

// The first verb in an MCP tool's name says whether it reads or writes.
export function mcpWrites(toolName) {
  const words = toolName
    .split("__")
    .slice(2)
    .join("_")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[\s_.-]+/);
  const verb = words.find((w) => writeVerbs.has(w) || readVerbs.has(w));
  return writeVerbs.has(verb);
}

// ---------------------------------------------------------------------------
// Tool calls

const fileTools = new Set([
  "Read",
  "Edit",
  "Write",
  "MultiEdit",
  "Glob",
  "Grep",
  "NotebookEdit",
]);
const writeTools = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

const match = (rules, text) => rules.find(([rule]) => rule.test(text))?.[1];

const inTemp = (path) =>
  isAbsolute(path) &&
  [tmpdir(), "/tmp"].some((root) => {
    const rel = relative(root, path);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  });

// Why a tool call is the owner's step, or null when the agent may take it.
export function ownerStep(
  toolName,
  input = {},
  { workspace, labels = {}, blocked = [] },
) {
  if (toolName.startsWith("mcp__")) {
    if (desktopTools.test(toolName))
      return "control the desktop or the owner's browser";
    if (boardGates.test(toolName)) return "decide or direct work on the board";
    return mcpWrites(toolName)
      ? `change data through the MCP tool ${toolName}`
      : null;
  }
  // Bash, PowerShell, Monitor: whatever runs a command.
  if (typeof input.command === "string") {
    const command = withoutProse(input.command);
    const base = decide("Bash", { command }, { workspace });
    if (base.behavior !== "allow") return base.reason;
    const rules = [...shellRules, ...labelRules(labels), ...blocked];
    if (shellWrites.test(command)) rules.push(...controlFiles);
    return match(rules, command) ?? null;
  }
  if (!fileTools.has(toolName)) return null;
  const paths = [
    input.file_path,
    input.path,
    input.notebook_path,
    input.glob,
    toolName === "Glob" ? input.pattern : null, // Grep's pattern is content
  ].filter((path) => typeof path === "string" && path);
  const rules = writeTools.has(toolName)
    ? [...secretFiles, ...controlFiles, ...blocked]
    : secretFiles;
  for (const path of paths) {
    const reason = match(rules, path);
    if (reason) return reason;
  }
  const base = decide(toolName, input, { workspace });
  if (base.behavior === "allow") return null;
  return paths.length && paths.every(inTemp) ? null : base.reason;
}

// ---------------------------------------------------------------------------
// Questions

// Topics the agent may not settle by recommending an answer to itself. Questions
// come in English or Vietnamese.
const ownerTopics = re(
  String.raw`(?<![\p{L}\p{N}])(?:money|pay(?:ment|ments|out|outs)?|refunds?|credits?|invoices?|billing|charges?|purchases?|e-?mails?|customers?|` +
    String.raw`merg(?:e|es|ed|ing)|deploy(?:s|ed|ing|ment|ments)?|releas(?:e|es|ed|ing)|publish(?:es|ed|ing)?|production|IAM|credentials?|passwords?|secrets?|` +
    String.raw`(?:api|access|auth)[ \-]?(?:keys?|tokens?)|` +
    String.raw`tiền|thanh toán|hoàn tiền|hoá đơn|hóa đơn|khách hàng|gộp|triển khai|phát hành|xuất bản|đăng bài|mật khẩu|bí mật|khoá api|khóa api)(?![\p{L}\p{N}])`,
  "iu",
);
const recommended = /\((?:recommended|khuyến nghị|khuyên dùng|đề xuất)\)/i;

// { answers } when every question can be answered for the owner, else { reason }.
export function answerQuestions(questions, topics = []) {
  if (!Array.isArray(questions) || !questions.length)
    return { reason: "it has no question" };
  const answers = {};
  for (const q of questions) {
    const options = (Array.isArray(q?.options) ? q.options : []).filter(
      (o) => o?.label,
    );
    if (!options.length) return { reason: "it has no options to choose from" };
    const text = [
      q.question,
      q.header,
      ...options.flatMap((o) => [o.label, o.description]),
    ]
      .filter(Boolean)
      .join("\n")
      .normalize("NFC");
    for (const topic of [ownerTopics, ...topics]) {
      const hit = text.match(topic);
      if (hit) return { reason: `it is about "${hit[0]}"` };
    }
    const marked = options.filter((o) =>
      recommended.test(o.label.normalize("NFC")),
    );
    const chosen =
      q.multiSelect && marked.length ? marked : [marked[0] ?? options[0]];
    answers[q.question] = chosen.map((o) => o.label).join(", ");
  }
  return { answers };
}

// ---------------------------------------------------------------------------
// Settings

const fail = (text) => {
  throw new Error(`project.yaml runtime.claude.unattended${text}`);
};
const pattern = (source, where) => {
  if (typeof source !== "string" || !source.trim())
    fail(`${where} must be a regular expression`);
  try {
    return re(source, "iu");
  } catch (error) {
    return fail(`${where} is not a valid regular expression: ${error.message}`);
  }
};

// The project's settings, or null when the owner answers on the board. Anything
// unclear is an error: a typo must not turn the mode on or drop a rule.
export function unattendedSettings(manifest) {
  const raw = manifest?.runtime?.claude?.unattended;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw))
    fail(" must be a mapping with enabled: true or false");
  for (const key of Object.keys(raw))
    if (!["enabled", "blocked", "owner_topics"].includes(key))
      fail(`.${key} is not a setting`);
  if (typeof raw.enabled !== "boolean") fail(".enabled must be true or false");
  const list = (key) => {
    const value = raw[key] ?? [];
    if (!Array.isArray(value)) fail(`.${key} must be a list`);
    return value;
  };
  const blocked = list("blocked").map((rule, i) => {
    if (typeof rule?.reason !== "string" || !rule.reason.trim())
      fail(`.blocked[${i}].reason must say what the step does`);
    return [
      pattern(rule.pattern, `.blocked[${i}].pattern`),
      rule.reason.trim(),
    ];
  });
  const topics = list("owner_topics").map((topic, i) =>
    pattern(topic, `.owner_topics[${i}]`),
  );
  return raw.enabled ? { blocked, topics } : null;
}

// ---------------------------------------------------------------------------
// The supervisor the runner asks instead of the owner

const stepRefusal = (reason) =>
  `Blocked: only the owner may ${reason}. Do not do this step and do not try another way to do it. Continue with the rest of the work, and list this step under "Decisions needed" in your final message with your recommendation.`;
const questionRefusal = (reason) =>
  `Nobody is at the board, and this question is for the owner because ${reason}. Do not choose for them. Continue with the work that does not depend on it, and write the question under "Decisions needed" in your final message with your recommendation.`;

// One JSON line per decision in <dir>/<date>.jsonl.
export function createAuditLog(dir, now = () => new Date()) {
  mkdirSync(dir, { recursive: true });
  return (entry) => {
    const time = now().toISOString();
    appendFileSync(
      join(dir, `${time.slice(0, 10)}.jsonl`),
      `${JSON.stringify({ time, ...entry })}\n`,
    );
  };
}

export function createSupervisor({ settings, labels = {}, log }) {
  // Before any tool runs, also one that the project's allow rules approve.
  // Returns why it is refused, or null.
  function check({ issue, workspace }, toolName, input) {
    const reason = ownerStep(toolName, input, {
      workspace,
      labels,
      blocked: settings.blocked,
    });
    return reason
      ? refuse(issue, toolName, input, reason, stepRefusal(reason))
      : null;
  }

  function refuse(issue, toolName, input, reason, message) {
    log({
      issue,
      decision: "deny",
      tool: toolName,
      input: describe(toolName, input),
      reason,
    });
    return { message, reason };
  }

  // What Claude Code would ask the owner: { message, reason } when refused, else
  // { updatedInput, answers? }.
  function answer(context, toolName, input, decisionReason) {
    const { issue } = context;
    if (toolName === "AskUserQuestion") {
      const { answers, reason } = answerQuestions(
        input.questions,
        settings.topics,
      );
      if (reason)
        return refuse(issue, toolName, input, reason, questionRefusal(reason));
      log({ issue, decision: "answer", tool: toolName, answers });
      return { updatedInput: { ...input, answers }, answers };
    }
    const refused = check(context, toolName, input);
    if (refused) return refused;
    if (/^dangerous rm/i.test(decisionReason ?? "")) {
      const reason = "run a dangerous rm";
      return refuse(issue, toolName, input, reason, stepRefusal(reason));
    }
    log({
      issue,
      decision: "allow",
      tool: toolName,
      input: describe(toolName, input),
    });
    return { updatedInput: input };
  }

  return { check, answer };
}
