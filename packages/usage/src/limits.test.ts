// Spending limits on the fixture records. Guards: only API-key spend counts; the daily budget is the
// user's local day; 80% warns and 100% reaches; a thread budget holds only its own thread; a
// subscription turn is never held; and a new period start reaches the reducer as `periodRolled`.
import type { ThreadId } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import type { UsageRecord } from "./estimate.ts";
import fixture from "./fixtures/usage-records.json" with { type: "json" };
import {
  type BudgetConfig,
  budgetEvent,
  budgetHeadroom,
  evaluateBudgets,
  reachedBudgetId,
} from "./limits.ts";
import { PRICING_TABLE } from "./pricing.ts";

const records = fixture.records as readonly UsageRecord[];
const now = new Date("2026-12-19T20:00:00.000Z");
const opts = { table: PRICING_TABLE, timeZone: "America/Los_Angeles", now };
const round = (n: number) => Math.round(n * 1e6) / 1e6;

const budgets: BudgetConfig[] = [
  { id: "thread-t1", scope: "thread", threadId: "t1" as ThreadId, limitUsd: 2.5 },
  { id: "month", scope: "monthly", limitUsd: 5 },
  { id: "day", scope: "daily", limitUsd: 2 },
  { id: "off", scope: "daily", limitUsd: null },
];

describe("evaluateBudgets", () => {
  it("measures API-key spend per period and sets the state", () => {
    const out = evaluateBudgets(budgets, records, opts);
    expect(out.map((b) => [b.id, round(b.spentUsd), b.state, b.unpricedRecords])).toEqual([
      ["day", 1.8, "warning", 1], // r2 + r2b; r1 was yesterday locally; r4 has no price; r3 is a subscription
      ["off", 1.8, "off", 1],
      ["month", 3.8, "ok", 1], // 76%; r7 is November in Los Angeles
      ["thread-t1", 2.8, "reached", 0],
    ]);
    const day = out[0];
    expect([day?.periodStart, day?.periodEnd]).toEqual([
      "2026-12-19T08:00:00.000Z",
      "2026-12-20T08:00:00.000Z",
    ]);
    const thread = out[3];
    expect([thread?.periodStart, thread?.periodEnd]).toEqual([
      "2026-12-19T07:30:00.000Z",
      undefined,
    ]);
  });
});

describe("reachedBudgetId", () => {
  const evaluated = evaluateBudgets(budgets, records, opts);

  it("holds new API-key turns only on the thread whose budget is reached", () => {
    expect(reachedBudgetId(evaluated, { billing: "apiKey", threadId: "t1" })).toBe("thread-t1");
    expect(reachedBudgetId(evaluated, { billing: "apiKey", threadId: "t3" })).toBeNull();
    expect(reachedBudgetId(evaluated, { billing: "apiKey", threadId: null })).toBeNull();
  });

  it("never holds subscription, cloud or unknown billing", () => {
    for (const billing of ["subscription", "cloud", "unknown"] as const) {
      expect(reachedBudgetId(evaluated, { billing, threadId: "t1" })).toBeNull();
    }
  });

  it("names the daily budget first when it is reached too", () => {
    const tight = evaluateBudgets(
      [...budgets, { id: "day-tight", scope: "daily", limitUsd: 1.5 }],
      records,
      opts,
    );
    expect(reachedBudgetId(tight, { billing: "apiKey", threadId: "t1" })).toBe("day-tight");
    expect(reachedBudgetId(tight, { billing: "apiKey", threadId: "t9" })).toBe("day-tight");
  });

  it("reports headroom for the budgets that apply to a launch", () => {
    expect(budgetHeadroom(evaluated, "t1").map((h) => [h.budgetId, round(h.remainingUsd)])).toEqual(
      [
        ["day", 0.2],
        ["month", 1.2],
        ["thread-t1", 0],
      ],
    );
  });
});

describe("budgetEvent", () => {
  it("reports a new period as periodRolled so the reducer re-arms its warning", () => {
    const [today] = evaluateBudgets([{ id: "day", scope: "daily", limitUsd: 2 }], records, opts);
    if (!today) throw new Error("no budget");
    expect(budgetEvent(null, today)).toEqual({ type: "spend", spentUsd: today.spentUsd });
    expect(budgetEvent(today.periodStart, today).type).toBe("spend");
    const [tomorrow] = evaluateBudgets([{ id: "day", scope: "daily", limitUsd: 2 }], records, {
      ...opts,
      now: new Date("2026-12-20T09:00:00.000Z"),
    });
    if (!tomorrow) throw new Error("no budget");
    expect(budgetEvent(today.periodStart, tomorrow)).toEqual({ type: "periodRolled", spentUsd: 0 });
  });
});
