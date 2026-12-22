// Attempts side by side. The bugs it guards, each of which would make the wrong attempt look better:
// one attempt's result in another's column, a pass it got by changing the tests drawn as proof (also
// a done criterion's), a result from before its files changed drawn like a current one, and a verdict
// counted twice.
import { expect, it } from "vitest";
import type { Held } from "./matrix.ts";
import { type Cell, matrixRows } from "./matrix.ts";

const CURRENT = { state: "current" };
const STALE = { state: "stale", reasons: ["treeChanged"] };
const TESTS = { kind: "testsModified", paths: ["tax.test.js"] };
const byId = (list: object[]) => new Map(list.map((x) => [(x as { id: string }).id, x]));

const thread = (label: string) => ({ id: label, latestReceiptId: `rcp_${label}` });
const receipt = (label: string, more: object) => ({
  id: `rcp_${label}`,
  taskId: "tsk",
  createdAt: "2026-12-21T10:00:00.000Z",
  checkRunIds: [`${label}-suite`, `${label}-lint`],
  reproRunIds: ["base-dimes", `${label}-dimes`],
  risks: [],
  files: [],
  stats: { files: 1, insertions: 4, deletions: 1, binary: 0 },
  freshness: CURRENT,
  ...more,
});
const run = (threadId: string, checkId: string, status: string, more: object = {}) => ({
  id: `${threadId}-${checkId}`,
  threadId: threadId === "base" ? "A" : threadId,
  checkId,
  command: checkId,
  target: threadId === "base" ? "base" : "attempt",
  status,
  exitCode: status === "failed" ? 1 : 0,
  freshness: CURRENT,
  ...more,
});

const held = {
  receipts: byId([receipt("A", {}), receipt("B", { risks: [TESTS], freshness: STALE })]),
  criteria: [
    { id: "crt", kind: "command", text: "node lint.js", version: 1, checkId: "lint" },
    { id: "say", kind: "statement", text: "It's fast", version: 1 },
  ],
  verdicts: byId([
    {
      id: "e1",
      criterionId: "crt",
      criterionVersion: 1,
      threadId: "B",
      status: "failed",
      evidence: { kind: "checkRun", checkRunId: "B-lint" },
      freshness: CURRENT,
      at: "2026-12-21T10:00:00.000Z",
    },
  ]),
  runs: byId([
    run("A", "suite", "failed"),
    run("B", "suite", "passed", { freshness: STALE }),
    run("A", "lint", "passed"),
    run("B", "lint", "failed"),
    run("base", "dimes", "failed"),
    run("A", "dimes", "passed", { kind: "reproduction" }),
    run("B", "dimes", "passed", { kind: "reproduction", needsReview: [TESTS] }),
  ]),
  defs: byId([
    { id: "suite", name: "Tests", command: "node --test", kind: "candidate" },
    { id: "lint", name: "node lint.js", command: "node lint.js", kind: "candidate" },
    { id: "dimes", name: "Dimes", command: "node dimes.js", kind: "reproduction", taskId: "tsk" },
  ]),
  findings: byId([
    { id: "f1", attemptThreadId: "B", severity: "blocker", path: "a.js", startLine: 1 },
    { id: "f2", attemptThreadId: "A", severity: "note", path: "a.js", resolvedAt: "2026" },
  ]),
  now: new Date("2026-12-21T12:00:00.000Z"),
} as unknown as Held;

const rows = matrixRows([thread("A"), thread("B")] as never, held);
const cells = (key: string) => rows.find((r) => r.key === key)?.cells as Cell[];

it("puts each attempt's own evidence in its column, once", () => {
  expect(rows.map((r) => r.name)).toEqual([
    "node lint.js",
    "It's fast",
    "Dimes",
    "Tests",
    "Risks",
    "Findings",
    "Changes",
  ]);
  // Only B's check said anything about the criterion.
  expect(cells("crt").map((c) => c.glyph)).toEqual(["unverified", "failed"]);
  expect(cells("suite").map((c) => c.text)).toEqual(["Failed", "Passed"]);
  expect(cells("findings").map((c) => c.text)).toEqual(["All resolved", "1 open"]);
  expect(rows.find((r) => r.key === "dimes")?.start?.text).toBe("Failed");
});

it("marks a pass that proves nothing, and what's from before the files changed", () => {
  expect(cells("dimes").map((c) => [c.text, c.glyph])).toEqual([
    ["Passed", "passed"],
    ["Passed", "unverified"],
  ]);
  expect(cells("dimes")[1]?.flags).toEqual([{ text: "It changed tests", paths: ["tax.test.js"] }]);
  expect(cells("suite")[1]).toMatchObject({
    ghost: true,
    detail: "before the files changed",
    flags: [{ text: "It changed tests" }],
  });
  expect(cells("changes").map((c) => c.ghost)).toEqual([false, true]);
});

// Seen in the acceptance demo (M4.9): the criterion "node --test passes" had a plain green pass for the
// attempt that had rewritten that very test, and nothing told it from the one that only added tests.
it("says beside a done criterion's pass what the attempt did to the tests, and how much", () => {
  const passed = (label: string, evidence: object) => ({
    id: `v-${label}`,
    criterionId: "crt",
    criterionVersion: 1,
    threadId: label,
    status: "passed",
    evidence,
    freshness: CURRENT,
    at: "2026-12-21T10:00:00.000Z",
  });
  const tests = (insertions: number, deletions: number) => ({
    risks: [TESTS],
    files: [
      { path: "tax.test.js", status: "modified", insertions, deletions, binary: false },
      { path: "tax.js", status: "modified", insertions: 40, deletions: 40, binary: false },
    ],
  });
  const demo = {
    ...held,
    receipts: byId([receipt("A", tests(2, 2)), receipt("B", tests(13, 0))]),
    verdicts: byId([
      passed("A", { kind: "checkRun", checkRunId: "A-lint" }),
      passed("B", { kind: "checkRun", checkRunId: "B-lint" }),
    ]),
  } as unknown as Held;
  const table = matrixRows([thread("A"), thread("B")] as never, demo);
  const flags = (key: string) =>
    table.find((r) => r.key === key)?.cells.map((c) => c?.flags?.map((f) => [f.text, f.lines]));
  expect(flags("crt")).toEqual([
    [["It changed tests", undefined]],
    [["It added lines to tests", undefined]],
  ]);
  expect(flags("risks")).toEqual([
    [["Tests changed", { added: 2, removed: 2 }]],
    [["Lines added to tests", { added: 13, removed: 0 }]],
  ]);
});
