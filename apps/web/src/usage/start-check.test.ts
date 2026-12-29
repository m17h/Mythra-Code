// The headroom check before an extra run (M4.6): when it has to be agreed to first, on a plan (near,
// full, stale, reset, one model's window, a batch), on an API key, and when nothing says who pays.
import { describe, expect, it } from "vitest";
import type { Budget, Credits } from "./math.ts";
import { checkStart, type PlanWindow } from "./start-check.ts";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const at = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();

const check = (o: Partial<Parameters<typeof checkStart>[0]>) =>
  checkStart({
    billing: "subscription",
    windows: [],
    budgets: [],
    model: "claude-opus-5-5 Opus 5.5",
    runs: 1,
    now: NOW,
    ...o,
  });
const ids = (o: Partial<Parameters<typeof checkStart>[0]>) => check(o).reasons.map((r) => r.id);

describe("on a plan", () => {
  const w = (window: string, usedPercent: number | null, more: Partial<PlanWindow> = {}) => ({
    window,
    usedPercent,
    resetsAt: at(2),
    asOf: at(0),
    ...more,
  });
  it.each<[string, PlanWindow[], number, string[]]>([
    ["room for one", [w("5h", 60), w("weekly", 90)], 1, []],
    ["a long run could use up the rest", [w("5h", 80)], 1, ["near:5h"]],
    ["the week is nearly over", [w("5h", 10), w("weekly", 95)], 1, ["near:weekly"]],
    ["nothing left", [w("5h", 100)], 1, ["full:5h"]],
    ["over 100, as a provider may report", [w("5h", 104)], 1, ["full:5h"]],
    ["room for one isn't room for ten", [w("5h", 60), w("weekly", 60)], 10, ["near:5h"]],
    ["a big batch on an unused window", [w("5h", 0), w("weekly", 0)], 20, ["near:5h"]],
    [
      "two windows at once, the short one first",
      [w("weekly", 99), w("5h", 99)],
      1,
      ["near:5h", "near:weekly"],
    ],
    // Stale: the last known share still counts, until the window started over.
    ["near when it was last read", [w("5h", 90, { asOf: at(-3) })], 1, ["near:5h"]],
    ["started over since", [w("5h", 100, { asOf: at(-6), resetsAt: at(-1) })], 1, []],
    ["the engine says it started over", [w("5h", 0, { reset: true, resetsAt: at(-1) })], 1, []],
    ["another model's window", [w("weekly Fable", 100)], 1, []],
    ["this model's window", [w("weekly Opus", 100)], 1, ["full:weekly Opus"]],
    // Cursor's API models have a part of their own; another model isn't stopped by it.
    ["another part of the month", [w("monthly", 60), w("monthly API", 100)], 1, []],
    ["never reported", [w("5h", null)], 1, []],
    ["nothing to start", [w("5h", 100)], 0, []],
  ])("%s", (_, windows, runs, expected) => {
    expect(ids({ windows, runs })).toEqual(expected);
  });

  it("dates figures that may be off by now", () => {
    const old = { asOf: at(-3) };
    expect(check({ windows: [w("weekly", 40, old)] })).toEqual({
      reasons: [],
      note: "The figures are as of 3 hr ago, so less may be left now.",
    });
    expect(check({ windows: [w("weekly", 97, { ...old, resetsAt: undefined })] })).toEqual({
      reasons: [
        {
          id: "near:weekly",
          text: "3% of the weekly limit is left (as of 3 hr ago), and this run may well use it up.",
        },
      ],
      note: null,
    });
    expect(check({ windows: [w("weekly", 40)] }).note).toBeNull();
  });
});

describe("billed by use", () => {
  const budget = (state: string) =>
    ({ id: "b", scope: "daily", limitUsd: 10, spentUsd: 10, state }) as unknown as Budget;
  const credits = (remainingUsd: number | null) => ({ remainingUsd }) as unknown as Credits;

  it("asks before every run on an API key, whatever a plan has left", () => {
    const windows = [{ window: "5h", usedPercent: 100 }];
    expect(check({ billing: "apiKey", windows, runs: 3 }).reasons).toEqual([
      { id: "paid", text: "These 3 runs are billed to your API key: you pay for what they use." },
    ]);
  });

  it.each([
    ["a spending limit is reached", { budgets: [budget("reached")] }, ["paid", "spendingLimit"]],
    ["a spending limit is near", { budgets: [budget("warning")] }, ["paid"]],
    ["no credits left", { credits: credits(0) }, ["paid", "noCredits"]],
    ["credits couldn't be read", { credits: credits(null) }, ["paid"]],
  ])("%s", (_, more, expected) => {
    expect(ids({ billing: "apiKey", ...more })).toEqual(expected);
  });

  it("asks for a cloud account, and when nothing says who pays", () => {
    expect(ids({ billing: "cloud" })).toEqual(["paid"]);
    expect(ids({ billing: "unknown" })).toEqual(["unknownBilling"]);
  });
});
