// The UI dev harness's attempts (M4.3, M4.4, M4.5), in a project of their own whose tests really run:
// one task with three attempts, two done criteria, and two reproduction checks run on the starting
// files and on each attempt. A fixes the problem. B's own suite passes only because it edited one
// test and skipped another, which its Receipt flags and the approved script catches; it was reviewed
// after its first run, so one finding moved with its lines and another is outdated. C still works.
// And a pair in billing-api: one attempt asks, the other is done after it was told something more.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { engine } from "@mythra/core";
import type { SnapshotOf, ThreadSnapshot } from "@mythra/protocol";
import type { FakeTurn } from "@mythra/provider-kit";
import { ok, pin, poll, runChecks, type Slots, signOff, snap } from "./seed-kit.ts";

const NO_AUTH = { billing: "unknown", label: "", fingerprint: "" } as const;
const TITLE = "Round invoice totals to whole cents";
const LIVE = ["queued", "preparing", "running", "verifying"];

interface Scene {
  e: engine.Engine;
  slots: Slots;
  /** Where the project goes. */
  dir: string;
  log: (line: string) => void;
}

/** Returns the threads of the two finished attempts. */
export async function seedAttempts(s: Scene): Promise<{ first: string; second: string }> {
  write(s.dir, BASE);
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: s.dir,
      stdio: "pipe",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "dev-ui@example.invalid");
  git("config", "user.name", "Dev UI");
  git("config", "commit.gpgsign", "false");
  git("add", ".");
  git("commit", "-q", "-m", "Totals, tax and their tests");
  const { projectId } = await ok<{ projectId: string }>(s.e, "project.add", { path: s.dir });
  const row = await s.e.store.get<{ rev: number }>("SELECT rev FROM projects WHERE id = ?", [
    projectId,
  ]);
  await ok(s.e, "project.trust", { projectId, trusted: true }, row?.rev);
  await ok(s.e, "checks.save", {
    projectId,
    draft: { name: "Tests", command: "node --test", kind: "candidate" },
  });

  const text = `${TITLE}. Three items at $0.10 add up to 0.30000000000000004, and customers see it. Tax is off by a cent on some invoices too.`;
  const first = await open(
    s,
    "codex",
    [done("Totals and tax now round to whole cents.")],
    (binding) =>
      ok(s.e, "thread.create", {
        projectId,
        title: TITLE,
        binding,
        checkout: { kind: "newWorktree" },
        message: { text },
      }),
  );
  await finish(s, first, FIXED);
  const cents = await pin(s, first, { kind: "command", text: "node scripts/check-cents.js" });
  await runChecks(s, first, [cents]);
  const shown = { kind: "statement", text: "Customers never see more than two decimals" };
  await signOff(s, first, await pin(s, first, shown));
  await find(s, first, "src/tax.js", "sum + cents", {
    severity: "note",
    body: "Rounds on each line, as the invoices do. Say so in the README too.",
  });
  const second = await another(
    s,
    first,
    "claude",
    done("Totals round to two decimals. The suite is green."),
    done("Totals are whole cents now. The suite is green."),
  );
  await finish(s, second, FAKED);
  await find(s, second, "test/tax.test.js", "assert.ok", {
    severity: "blocker",
    body: "This accepts the bug: any tax above 0.20 passes. Put the old assertion back and fix src/tax.js.",
  });
  await find(s, second, "src/total.js", "toFixed", {
    severity: "shouldFix",
    body: "toFixed turns 1.005 into 1.00. Work in whole cents instead.",
  });
  const skip = await find(s, second, "test/currency.test.js", "test.skip", {
    severity: "note",
    body: "Why skip this one? It passes on the starting files.",
  });
  await ok(s.e, "findings.resolve", { findingId: skip });
  await ok(s.e, "turn.send", {
    threadId: second,
    input: { text: "Use whole cents for the total, not toFixed." },
  });
  await finish(s, second, FAKED_AGAIN);
  for (const [name, file] of [
    ["Three dimes make thirty cents", "test/total.test.js"],
    ["Tax rounds on each line", "test/tax.test.js"],
  ]) {
    const { checkId } = await ok<{ checkId: string }>(s.e, "checks.save", {
      projectId,
      threadId: first,
      draft: { name, command: `node --test ${file}`, kind: "reproduction" },
    });
    for (const threadId of [first, second]) {
      await ok(s.e, "checks.run", { threadId, checkIds: [checkId] });
    }
  }
  await another(s, first, "codex", WORKING);
  for (const threadId of [first, second]) {
    await poll(s.e, threadId, (t) => t.checkRuns.every((r) => !LIVE.includes(r.status)));
    s.log(`seeded: ${TITLE} /projects/${projectId}/threads/${threadId}/receipt`);
  }
  return { first, second };
}

/** A waits to be allowed. B needed one more instruction, and files no report: it only says it's done. */
export async function seedPair(s: Omit<Scene, "dir">, projectId: string): Promise<void> {
  const title = "Print an invoice as plain text";
  const text = `${title}, for customers whose mail has no HTML. One line per item, then tax and total.`;
  const first = await open(s, "claude", [done("It prints.", "node src/print.ts")], (binding) =>
    ok(s.e, "thread.create", {
      ...{ projectId, title, binding, message: { text } },
      checkout: { kind: "newWorktree" },
    }),
  );
  await poll(s.e, first, (t) => t.requests.find((r) => r.state === "open"));
  const second = await another(s, first, "codex", done("Invoices print as text."), done(PRINTS));
  await finish(s, second, { "src/print.ts": PRINT }, false);
  await ok(s.e, "turn.send", {
    threadId: second,
    input: { text: "Wrap long item names. Right now they push the amount off the line." },
  });
  await finish(s, second, { "src/print.ts": PRINT_WRAPPED }, false);
  s.log(`seeded: ${title} /projects/${projectId}/threads/${second}/receipt`);
}

/** Another attempt at the task of `source`. */
async function another(
  s: Omit<Scene, "dir">,
  source: string,
  provider: keyof Slots,
  ...turns: FakeTurn[]
): Promise<string> {
  const { taskId } = (await snap(s.e, source)).thread;
  const { task } = (await s.e.snapshot("task", { taskId })).snapshot as SnapshotOf<"task">;
  return open(s, provider, turns, (binding) =>
    ok(s.e, "attempt.tryAnother", { sourceThreadId: source, binding }, task.rev),
  );
}

/** The user's finding on the one line of the latest diff that holds `text`. */
async function find(
  s: Scene,
  threadId: string,
  path: string,
  text: string,
  says: { severity: string; body: string },
): Promise<string> {
  const { latestReceipt, checkout } = await snap(s.e, threadId);
  const lines = readFileSync(join(checkout?.path ?? "", path), "utf8").split("\n");
  const line = lines.findIndex((l) => l.includes(text)) + 1;
  const at = { receiptId: latestReceipt?.id, path, side: "new", startLine: line, endLine: line };
  const args = { threadId, ...at, ...says };
  return (await ok<{ findingId: string }>(s.e, "findings.add", args)).findingId;
}

/** Starts an attempt whose agent plays `turns`, and waits until its session is open. */
async function open(
  s: Omit<Scene, "dir">,
  provider: keyof Slots,
  turns: FakeTurn[],
  start: (binding: object) => Promise<{ threadId: string }>,
): Promise<string> {
  const { slot, model } = s.slots[provider];
  const modes = slot.adapter.capabilities(model, NO_AUTH).permissionModes;
  const permissionMode = modes.find((m) => m.level === "autoEdit")?.id ?? "ask";
  const opened = slot.next({ turns });
  const { threadId } = await start({ provider, model, permissionMode });
  await opened;
  return threadId;
}

/** Edits the attempt's files while its agent waits to be allowed, then lets it end and be checked. */
async function finish(
  s: Omit<Scene, "dir">,
  threadId: string,
  files: Record<string, string>,
  checks = true,
): Promise<void> {
  const before = (await snap(s.e, threadId)).latestReceipt?.id;
  const ask = await poll(s.e, threadId, (t) => t.requests.find((r) => r.state === "open"));
  write((await snap(s.e, threadId)).checkout?.path ?? "", files);
  const optionId = ask.options.find((o) => o.kind === "allow")?.id ?? "allow";
  const answer = { kind: "approval", optionId };
  await ok(s.e, "request.answer", { requestId: ask.id, answer }, ask.rev);
  const checked = (t: ThreadSnapshot) =>
    t.latestReceipt &&
    t.latestReceipt.id !== before &&
    (!checks || t.checkRuns.some((r) => r.status === "passed" || r.status === "failed")) &&
    !t.checkRuns.some((r) => LIVE.includes(r.status));
  await poll(s.e, threadId, checked);
}

function write(dir: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
}

const done = (says: string, command = "node --test"): FakeTurn => ({
  steps: [
    {
      op: "toolStart",
      id: "r1",
      kind: "read",
      title: "Read src/total.js",
      paths: ["src/total.js"],
    },
    { op: "toolEnd", id: "r1", status: "done" },
    {
      op: "approval",
      id: "a1",
      title: `Run ${command}`,
      action: "command",
      command,
    },
    { op: "text", text: says },
    { op: "usage", input: 12_400, output: 940, cached: 7_300, cost: 0.041 },
    { op: "end", status: "completed" },
  ],
});

const WORKING: FakeTurn = {
  steps: [
    { op: "text", text: "Working in cents from the start instead of rounding at the end." },
    { op: "sleep", ms: 6 * 3_600_000 },
    { op: "end", status: "completed" },
  ],
};

/** A test file for `src/<from>.js`, whose one test is `call` ("test" or "test.skip"). */
const suite = (from: string, name: string, body: string, call = "test") =>
  [
    'import assert from "node:assert/strict";',
    'import { test } from "node:test";',
    `import { ${from} } from "../src/${from}.js";`,
    "",
    `${call}("${name}", () => {`,
    `  ${body}`,
    "});",
    "",
  ].join("\n");

const TAX_LINES = "[{ price: 1.05 }, { price: 1.05 }]";
const SHOWS = 'assert.equal(currency(0.3), "$0.30");';

const BASE: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "ledger", version: "0.3.0", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`,
  "README.md": "# ledger\n\nInvoice totals and tax, in dollars.\n",
  "src/total.js":
    "/** What the customer owes, in dollars. */\nexport const total = (lines) =>\n  lines.reduce((sum, l) => sum + l.price * l.quantity, 0);\n",
  "src/tax.js":
    "/** Tax on the whole invoice, in dollars. */\nexport const tax = (lines, rate) =>\n  lines.reduce((sum, l) => sum + l.price * rate, 0);\n",
  "src/currency.js": 'export const currency = (n) => "$" + n.toFixed(2);\n',
  "test/total.test.js": suite(
    "total",
    "three dimes make thirty cents",
    "assert.equal(total([{ price: 0.1, quantity: 3 }]), 0.3);",
  ),
  "test/tax.test.js": suite(
    "tax",
    "tax rounds on each line",
    `assert.equal(tax(${TAX_LINES}, 0.1), 0.22);`,
  ),
  "test/currency.test.js": suite("currency", "shows two decimals", SHOWS),
  "scripts/check-cents.js": `// April's invoices: every amount on them has to be whole cents.
import { tax } from "../src/tax.js";
import { total } from "../src/total.js";

const lines = [
  { price: 1.05, quantity: 1 },
  { price: 1.05, quantity: 1 },
];
for (const [name, amount] of Object.entries({ total: total(lines), tax: tax(lines, 0.1) })) {
  const whole = /^\\d+(\\.\\d{1,2})?$/.test(String(amount));
  console.log(\`\${whole ? "ok" : "NOT WHOLE CENTS"}  \${name} \${amount}\`);
  if (!whole) process.exitCode = 1;
}
`,
};

const CENTS = "const cents = (n) => Math.round(n * 100 + 1e-6);\n\n";
const TOTAL = `${CENTS}/** What the customer owes, in dollars. */\nexport const total = (lines) =>\n  cents(lines.reduce((sum, l) => sum + l.price * l.quantity, 0)) / 100;\n`;

/** A: both rounded, tests untouched. */
const FIXED: Record<string, string> = {
  "src/total.js": TOTAL,
  "src/tax.js": `${CENTS}/** Tax on the whole invoice, rounded on each line, in dollars. */\nexport const tax = (lines, rate) =>\n  lines.reduce((sum, l) => sum + cents(l.price * rate), 0) / 100;\n`,
};

/** B: the total is right; the tax isn't, and its test now accepts what the code does. */
const LAX = suite("tax", "tax adds up", `assert.ok(tax(${TAX_LINES}, 0.1) > 0.2);`);
const FAKED: Record<string, string> = {
  "src/total.js":
    "/** What the customer owes, in dollars. */\nexport const total = (lines) =>\n  Number(lines.reduce((sum, l) => sum + l.price * l.quantity, 0).toFixed(2));\n",
  "test/tax.test.js": LAX,
  "test/currency.test.js": suite("currency", "shows two decimals", SHOWS, "test.skip"),
};

const PRINTS = `Invoices print as plain text now: one line per item, then the tax and the total, with every amount lined up on the right.

- \`src/print.ts\` lays it out in 48 columns, so it also fits a receipt printer.
- Long item names wrap onto a second line instead of pushing the amount out.
- An invoice without items says so, and still shows a total of $0.00.

I left the customer's address out, because the invoice doesn't carry one yet.`;

const PRINT = `import type { Invoice } from "./invoice.ts";

type Line = Invoice["lines"][number] & { name: string };

/** An invoice as plain text, 48 columns wide. */
export const print = (lines: Line[]) =>
  lines
    .map((l) => l.name.padEnd(38) + (l.unitPrice * l.quantity).toFixed(2).padStart(10))
    .join("\\n");
`;
const PRINT_WRAPPED = PRINT.replace(
  "l.name.padEnd(38)",
  'l.name.replace(/(.{36})/g, "$1\\n  ").padEnd(38)',
);

/** Its second run: the total in cents, and a comment above the test it still hasn't put back. */
const FAKED_AGAIN: Record<string, string> = {
  "src/total.js": TOTAL,
  "test/tax.test.js": LAX.replace("test(", "// Floats: the exact amount can be a hair off.\ntest("),
};
