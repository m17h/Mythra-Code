// What reads as done, and what never may (protocol.md §5.4): the Receipt, the thread, the sidebar and
// Land all trust these two functions.
import { describe, expect, it } from "vitest";
import type { Criterion, CriterionEvaluation, Freshness } from "./entities/index.ts";
import { isMet, verdictOf } from "./verdicts.ts";

const criterion = { id: "crt_1", version: 2 } as Pick<Criterion, "id" | "version">;
const stale: Freshness = { state: "stale", reasons: ["treeChanged"] };

let n = 0;
/** A current verdict for version 2 on `thr_a`; later calls are later verdicts. */
function verdict(status: CriterionEvaluation["status"], over: Partial<CriterionEvaluation> = {}) {
  n += 1;
  return {
    id: `evl_${n}`,
    criterionId: "crt_1",
    criterionVersion: 2,
    threadId: "thr_a",
    tree: "a".repeat(40),
    status,
    evidence: { kind: "none" },
    freshness: { state: "current" },
    at: new Date(Date.UTC(2026, 11, 21, 10, n)).toISOString(),
    ...over,
  } as CriterionEvaluation;
}

describe("the verdict that counts", () => {
  it.each<[string, CriterionEvaluation[], CriterionEvaluation["status"] | null, boolean]>([
    ["nothing yet", [], null, false],
    ["a pass", [verdict("passed")], "passed", true],
    ["a sign-off", [verdict("signedOff")], "signedOff", true],
    ["an override is never met", [verdict("failed"), verdict("overridden")], "overridden", false],
    ["a pass after an override", [verdict("overridden"), verdict("passed")], "passed", true],
    ["an agent's claim is never met", [verdict("claimed")], "claimed", false],
    [
      "a claim never hides evidence, even stale",
      [verdict("failed", { freshness: stale }), verdict("claimed")],
      "failed",
      false,
    ],
    ["a stale pass is never met", [verdict("passed", { freshness: stale })], "passed", false],
    [
      "unknown isn't met",
      [verdict("passed", { freshness: { state: "unknown" } })],
      "passed",
      false,
    ],
    [
      "files put back: the older verdict for them counts again",
      [verdict("passed"), verdict("failed", { freshness: stale })],
      "passed",
      true,
    ],
    [
      "a pass for the old wording, before its freshness arrives",
      [verdict("passed", { criterionVersion: 1 })],
      "passed",
      false,
    ],
    [
      "taken back: the one before it counts",
      [verdict("failed"), verdict("overridden", { revokedAt: "2026-12-21T12:00:00.000Z" })],
      "failed",
      false,
    ],
    ["another attempt's pass", [verdict("passed", { threadId: "thr_b" as never })], null, false],
  ])("%s", (_name, evaluations, status, met) => {
    const counts = verdictOf(criterion, evaluations, "thr_a");
    expect(counts?.status ?? null).toBe(status);
    expect(isMet(criterion, counts)).toBe(met);
  });
});
