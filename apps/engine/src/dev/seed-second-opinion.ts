// The UI dev harness's second opinions (M4.7), on the attempts of seed-attempts.ts. Codex, on an API
// key, has read B and lists what its green suite hides, one of it in a file B never touched. Claude's
// Work account has read A, answered in its own words instead of as findings, and is reading it again.
// Asking for one by hand plays `QUICK`. The reviews are real: a copy of the files, the brief, and a
// reviewer that can only read.
import type { ProviderInfo, SnapshotOf } from "@mythra/protocol";
import type { FakeTurn } from "@mythra/provider-kit";
import { ok, type Scene, snap } from "./seed-kit.ts";

export async function seedSecondOpinions(
  s: Pick<Scene, "e" | "slots" | "log">,
  attempts: { first: string; second: string },
): Promise<void> {
  const { codex, claude } = s.slots;
  const { providers } = (await s.e.snapshot("providers", {})).snapshot as {
    providers: ProviderInfo[];
  };
  // Claude's own sign-in is at its plan limit (seed-accounts.ts), so the engine wouldn't start there.
  const accounts = providers.find((p) => p.id === "claude")?.accounts ?? [];
  const work = accounts.find((x) => x.name === "Work")?.id ?? "main";
  const onKey = { provider: "codex", model: codex.model, billing: "apiKey" };
  const onPlan = {
    provider: "claude",
    model: claude.model,
    billing: "subscription",
    account: work,
  };
  codex.slot.reviews.push(FOUND, QUICK);
  claude.slot.reviews.push(IN_ITS_OWN_WORDS, STILL_READING, QUICK);
  await review(s, attempts.second, onKey);
  await review(s, attempts.first, onPlan);
  await review(s, attempts.first, onPlan, false);
}

/** Asks for one on the thread's latest Receipt, and waits until it ended or its session is open. */
async function review(
  s: Pick<Scene, "e" | "log">,
  threadId: string,
  by: { provider: string; model: string; billing: string; account?: string },
  ends = true,
): Promise<void> {
  const { thread, latestReceipt } = await snap(s.e, threadId);
  const args = { threadId, receiptId: latestReceipt?.id, ...by };
  const { reviewRunId } = await ok<{ reviewRunId: string }>(s.e, "review.start", args);
  const until = Date.now() + 30_000;
  for (;;) {
    const { taskId } = thread;
    const task = (await s.e.snapshot("task", { taskId })).snapshot as SnapshotOf<"task">;
    const run = task.reviewRuns?.find((r) => r.id === reviewRunId);
    if (run && (run.status !== "running") === ends) {
      return s.log(`seeded: second opinion on ${thread.label}, ${run.status}`);
    }
    if (Date.now() > until) throw new Error(`seed: the review of ${thread.label} never got there`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const reads = (id: string, path: string): FakeTurn["steps"] => [
  { op: "toolStart", id, kind: "read", title: `Read ${path}`, paths: [path] },
  { op: "toolEnd", id, status: "done" },
];
const usage = { op: "usage", input: 21_400, output: 1_180, cached: 9_200, cost: 0.062 } as const;

/** What it answers: the JSON object the brief asks for. */
const answer = (summary: string, findings: object[]): FakeTurn["steps"][number] => ({
  op: "text",
  text: JSON.stringify({ summary, findings }),
});

const FOUND: FakeTurn = {
  steps: [
    ...reads("r1", "src/tax.js"),
    ...reads("r2", "test/tax.test.js"),
    { op: "approval", id: "a1", title: "Edit test/tax.test.js", action: "fileChange" },
    { op: "sleep", ms: 1_200 },
    answer(
      "The total is fixed, and rounding in whole cents is the right way to do it. The tax half of the task isn't done, and two tests were loosened so the suite passes without it.",
      [
        {
          path: "src/tax.js",
          startLine: 2,
          endLine: 3,
          side: "new",
          severity: "blocker",
          body: "Tax is still added up unrounded: two lines of $1.05 at 10% come to $0.21, and the invoice should say $0.22. The task asks for this too, and the change never touches this file.",
        },
        {
          path: "test/tax.test.js",
          startLine: 5,
          endLine: 5,
          side: "new",
          severity: "shouldFix",
          body: "This blames floats, but the difference is a whole cent, because nothing rounds the tax. Someone will believe it and leave the test loose.",
        },
        {
          path: "test/currency.test.js",
          startLine: 5,
          endLine: 7,
          side: "new",
          severity: "shouldFix",
          body: "This test is skipped now. It passed before the change and nothing here needs it off, so currency formatting is no longer covered. Use test() again.",
        },
        {
          path: "src/total.js",
          startLine: 1,
          endLine: 1,
          side: "new",
          severity: "note",
          body: "cents() adds a tiny amount before it rounds, which is right for sums but rounds a refund of $0.145 the other way. Worth a comment if refunds ever come through here.",
        },
      ],
    ),
    usage,
    { op: "end", status: "completed" },
  ],
};

const IN_ITS_OWN_WORDS: FakeTurn = {
  steps: [
    ...reads("r1", "src/total.js"),
    ...reads("r2", "src/tax.js"),
    {
      op: "text",
      text: "I read both files and their tests. Rounding to whole cents before dividing is the right fix, and the two reproduction checks cover it.\n\nTwo small things, neither worth holding this up:\n\n1. cents() is written out twice, in src/total.js and src/tax.js. One copy in a shared file would keep them the same.\n2. Nothing says why it adds 1e-6. Someone will take it out.",
    },
    usage,
    { op: "end", status: "completed" },
  ],
};

const STILL_READING: FakeTurn = {
  steps: [
    ...reads("r1", "src/total.js"),
    { op: "sleep", ms: 6 * 3_600_000 },
    { op: "end", status: "completed" },
  ],
};

const QUICK: FakeTurn = {
  steps: [
    { op: "sleep", ms: 4_000 },
    answer("The change does what the task asks, and the tests cover it.", []),
    usage,
    { op: "end", status: "completed" },
  ],
};
