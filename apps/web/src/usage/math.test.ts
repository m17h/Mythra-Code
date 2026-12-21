import { describe, expect, it } from "vitest";
import {
  type Budget,
  budgetPercent,
  creditsNote,
  formatTokens,
  formatUsd,
  limitsOffered,
  nextBudgets,
  parseLimit,
  spentUsd,
} from "./math.ts";

const amount = (billing: "apiKey" | "subscription" | "cloud", usd: number | null) => ({
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  estimatedCostUsd: usd,
  billing,
});

const budget = (b: Partial<Budget> & Pick<Budget, "id" | "scope">): Budget => ({
  limitUsd: 20,
  spentUsd: 0,
  state: "ok",
  periodStart: "2026-12-19T00:00:00.000Z",
  ...b,
});

describe("money", () => {
  it("rounds half a cent up, which n * 100 alone gets wrong", () => {
    expect(formatUsd(1.005)).toBe("$1.01");
    expect(formatUsd(0.125)).toBe("$0.13");
    expect(formatUsd(1234.5)).toBe("$1,234.50");
  });

  it("never shows a cost below a cent, or an unknown one, as $0", () => {
    expect(formatUsd(0.004)).toBe("<$0.01");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(null)).toBe("unknown");
  });

  it("never counts a subscription's equivalent price as spend (the sidebar's today)", () => {
    expect(spentUsd(amount("subscription", 31.5))).toBe(0);
    expect(spentUsd(amount("apiKey", 2))).toBe(2);
    expect(spentUsd(amount("cloud", null))).toBeNull();
  });
});

describe("tokens", () => {
  it("rounds at the unit's edge instead of printing 1000K", () => {
    expect(formatTokens(999_499)).toBe("999K");
    expect(formatTokens(999_600)).toBe("1.00M");
    expect(formatTokens(2_410_000)).toBe("2.41M");
    expect(formatTokens(812)).toBe("812");
  });
});

describe("spending limits", () => {
  it("are never offered for subscription billing alone", () => {
    const sub = { auth: { billing: "subscription" as const } };
    const key = { auth: { billing: "apiKey" as const } };
    expect(limitsOffered([sub, sub], [])).toBe(false);
    expect(limitsOffered([sub, key], [])).toBe(true);
    // One already set stays visible, so it can be turned off.
    expect(limitsOffered([sub], [budget({ id: "b1", scope: "daily" })])).toBe(true);
    // A provider that runs only on a key bills nothing until the key is saved.
    const keyOnly = (saved: boolean) => ({ ...key, apiKey: { saved } });
    expect(limitsOffered([sub, keyOnly(false)], [])).toBe(false);
    expect(limitsOffered([sub, keyOnly(true)], [])).toBe(true);
    // One with the choice bills its key once the key is chosen, before it's saved.
    expect(limitsOffered([{ ...keyOnly(false), billingOptions: {} }], [])).toBe(true);
  });

  it("shows a percent that agrees with the engine's state at the 80% line", () => {
    expect(budgetPercent({ spentUsd: 15.999, limitUsd: 20 })).toBe(79);
    expect(budgetPercent({ spentUsd: 16, limitUsd: 20 })).toBe(80);
    expect(budgetPercent({ spentUsd: 17, limitUsd: 20 })).toBe(85);
    expect(budgetPercent({ spentUsd: 1, limitUsd: null })).toBeNull();
  });

  it("changing one budget sends every other one back, since limits.set removes the rest", () => {
    const all = [
      budget({ id: "d", scope: "daily" }),
      budget({ id: "m", scope: "monthly", limitUsd: 300 }),
      budget({ id: "t", scope: "thread", threadId: "thr_1" as Budget["threadId"] & {} }),
    ];
    expect(nextBudgets(all, { scope: "daily", limitUsd: 40 })).toEqual([
      { id: "m", scope: "monthly", limitUsd: 300 },
      { id: "t", scope: "thread", threadId: "thr_1", limitUsd: 20 },
      { id: "d", scope: "daily", limitUsd: 40 },
    ]);
    expect(nextBudgets(all, { scope: "monthly", limitUsd: null })?.map((b) => b.id)).toEqual([
      "d",
      "t",
    ]);
    expect(nextBudgets([], { scope: "daily", limitUsd: 5 })).toEqual([
      { scope: "daily", limitUsd: 5 },
    ]);
  });

  it("sends nothing rather than delete a budget kind this build doesn't know", () => {
    const odd = budget({ id: "x", scope: "unknown" });
    expect(nextBudgets([odd], { scope: "daily", limitUsd: 5 })).toBeNull();
  });

  it("reads a typed limit and explains a bad one", () => {
    expect(parseLimit(" $1,000.50 ")).toEqual({ usd: 1000.5 });
    expect(parseLimit("12.345")).toHaveProperty("error");
    expect(parseLimit("0")).toHaveProperty("error");
    expect(parseLimit("")).toHaveProperty("error");
  });
});

describe("credits", () => {
  const read = { provider: "openrouter", readAt: "2026-12-21T10:00:00.000Z" } as const;
  it("say unavailable when the read failed, never a number, and name what bounds them", () => {
    expect(creditsNote({ ...read, remainingUsd: null })).toEqual({
      text: "Credits unavailable",
      empty: false,
    });
    expect(creditsNote({ ...read, remainingUsd: 12.5, bound: "account" }).text).toBe(
      "$12.50 in credits left",
    );
    expect(creditsNote({ ...read, remainingUsd: 4.25, bound: "key", resets: "monthly" }).text).toBe(
      "$4.25 left on this key's limit · resets monthly",
    );
    expect(creditsNote({ ...read, remainingUsd: 0, bound: "account" })).toEqual({
      text: "No credits left",
      empty: true,
    });
    expect(creditsNote({ ...read, remainingUsd: 0.004, bound: "account" }).text).toBe(
      "<$0.01 in credits left",
    );
  });
});
