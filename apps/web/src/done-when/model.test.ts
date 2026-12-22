// What a Done-when line may say. The bug this guards: something that isn't a pass on the files as
// they are now (an accepted failure, the agent's own claim, an old pass, one not looked at yet)
// drawn with the green tick or counted as met.
import { expect, it } from "vitest";
import type { Verdict } from "./model.ts";
import { type CheckRun, type Criterion, looksLikeCommand, metLine, standingOf } from "./model.ts";

const now = new Date(2026, 11, 21, 12, 0);
const at = (h: number, m: number) => new Date(2026, 11, 21, h, m).toISOString();
const time = (h: number, m: number) =>
  new Date(at(h, m)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const lint = {
  id: "crt_1",
  rev: 1,
  taskId: "tsk_1",
  kind: "command",
  text: "pnpm lint",
  version: 2,
  checkId: "chk_1",
  removed: false,
} as Criterion;
const run = (id: string, over: Partial<CheckRun> = {}) =>
  ({
    id,
    checkId: "chk_1",
    checkVersion: 1,
    threadId: "thr_1",
    target: "attempt",
    status: "passed",
    durationMs: 4100,
    endedAt: at(10, 44),
    ...over,
  }) as CheckRun;
const verdict = (over: Partial<Verdict> = {}) =>
  ({
    id: "evl_1",
    criterionId: "crt_1",
    criterionVersion: 2,
    threadId: "thr_1",
    tree: "a".repeat(40),
    status: "passed",
    evidence: { kind: "checkRun", checkRunId: "crn_1" },
    freshness: { state: "current" },
    at: at(10, 44),
    ...over,
  }) as Verdict;
const stand = (verdicts: Verdict[], runs: CheckRun[] = [run("crn_1")]) =>
  standingOf(lint, { threadId: "thr_1", verdicts, runs, defs: new Map(), now });

const override = { kind: "override", by: "local", reason: "flaky, #212" } as Verdict["evidence"];
const stale = (...reasons: string[]) => ({ state: "stale", reasons }) as Verdict["freshness"];

it.each<[string, Verdict[], string, boolean, string]>([
  ["a pass", [verdict()], "passed", true, `passed ${time(10, 44)} · 4.1 s`],
  [
    "an accepted failure",
    [verdict({ status: "overridden", evidence: override })],
    "accepted",
    false,
    `failed · accepted ${time(10, 44)}: flaky, #212`,
  ],
  [
    "the agent's claim",
    [verdict({ status: "claimed", evidence: { kind: "agentReport" } as Verdict["evidence"] })],
    "unverified",
    false,
    "the agent says it's done",
  ],
  [
    "a pass from before the files changed",
    [verdict({ freshness: stale("treeChanged") })],
    "unverified",
    false,
    `passed ${time(10, 44)} · 4.1 s, before the files changed`,
  ],
  [
    "a pass from before the criterion changed, whose own update is still on its way",
    [verdict({ criterionVersion: 1 })],
    "unverified",
    false,
    `passed ${time(10, 44)} · 4.1 s, before you edited this`,
  ],
  ["nothing", [], "unverified", false, "not run yet"],
])("says where a criterion stands: %s", (_name, verdicts, glyph, met, how) => {
  const s = stand(verdicts, verdicts.length ? undefined : []);
  expect({ glyph: s.glyph, met: s.met, how: s.how }).toEqual({ glyph, met, how });
  expect(metLine([s])).toBe(`${met ? 1 : 0} of 1 met`);
});

it("draws a verdict as a ghost, and never as met, until the files are read", () => {
  const s = stand([verdict({ freshness: { state: "unknown" } })]);
  expect(s).toMatchObject({ glyph: "passed", reading: true, met: false });
});

it("shows its check's run while it goes on, and says so when it couldn't tell", () => {
  const old = verdict({ freshness: stale("treeChanged") });
  expect(stand([old], [run("crn_1"), run("crn_2", { status: "running" })])).toMatchObject({
    glyph: "working",
    how: "running",
  });
  const late = run("crn_2", { status: "timedOut", endedAt: at(11, 5) });
  expect(stand([old], [run("crn_1"), late]).how).toBe(`timed out ${time(11, 5)}`);
  // A reproduction check's pass, when the attempt changed its tests (M4.4).
  const doubt = run("crn_3", { needsReview: [{ kind: "testsModified", paths: ["a.test.ts"] }] });
  expect(stand([], [doubt])).toMatchObject({
    glyph: "unverified",
    met: false,
    how: `passed ${time(10, 44)}, but this attempt changed what tests it`,
  });
});

it("takes a command for a command, and a sentence about one for a statement", () => {
  for (const t of ["pnpm --filter core test queue", "./gradlew test", "go test ./...", "make lint"])
    expect(looksLikeCommand(t), t).toBe(true);
  for (const t of ["pnpm check passes", "make sure it survives a restart", "go through settings"])
    expect(looksLikeCommand(t), t).toBe(false);
});
