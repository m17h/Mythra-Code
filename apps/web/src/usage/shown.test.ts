// Remaining or used (M3.37): every kind of limit reads both ways, its meter drains as it's used, and
// whether it's near its end never flips with the choice.
import { describe, expect, it } from "vitest";
import type { Budget, Credits } from "./math.ts";
import {
  ageText,
  budgetShare,
  byWindow,
  creditsShare,
  headroomText,
  resetText,
  showOf,
  windowLabel,
  windowShare,
} from "./shown.ts";

const budget = (spentUsd: number, state: Budget["state"]): Budget =>
  ({ id: "b1", scope: "daily", limitUsd: 0.55, spentUsd, state }) as Budget;
const credits = (remainingUsd: number | null, totalUsd?: number): Credits =>
  ({ provider: "openrouter", remainingUsd, bound: "key", totalUsd, readAt: "" }) as Credits;

describe("remaining or used", () => {
  it("defaults to remaining, including for an engine that doesn't save the choice", () => {
    expect(showOf(null)).toBe("remaining");
    expect(showOf({})).toBe("remaining");
    expect(showOf({ usage: { show: "used" } })).toBe("used");
  });

  it("reads a plan window both ways, the meter draining as it's used", () => {
    const w = { window: "5h", usedPercent: 38.4 };
    expect(windowShare(w, "remaining")).toEqual({ text: "62% left", fill: 62, near: false });
    expect(windowShare(w, "used")).toEqual({ text: "38% used", fill: 38, near: false });
    // A window that started over reads as all left; one not reported says so, with no meter.
    expect(windowShare({ window: "5h", usedPercent: 0, reset: true }, "remaining").text).toBe(
      "100% left",
    );
    expect(windowShare({ window: "5h", usedPercent: null }, "used")).toEqual({
      text: "not reported",
      fill: null,
      near: false,
    });
  });

  it("reads spending limits and credits both ways", () => {
    expect(budgetShare(budget(0.46, "warning"), "remaining").text).toBe("$0.09 left of $0.55");
    expect(budgetShare(budget(0.46, "warning"), "used").text).toBe("$0.46 of $0.55 used");
    expect(budgetShare(budget(0.6, "reached"), "remaining")).toMatchObject({
      text: "$0.00 left of $0.55",
      fill: 0,
    });
    expect(creditsShare(credits(4.25, 5), "remaining")).toMatchObject({
      text: "$4.25 left of $5.00",
      fill: 85,
    });
    expect(creditsShare(credits(4.25, 5), "used")).toMatchObject({
      text: "$0.75 of $5.00 used",
      fill: 15,
    });
    // Without what they're out of, only what's left can be said; a failed read never shows a number.
    expect(creditsShare(credits(4.25), "used").text).toBe("$4.25 left");
    expect(creditsShare(credits(null, 5), "used").text).toBe("unavailable");
    // A launch prompt's headroom follows the choice when its budget is known.
    expect(headroomText(0.09, budget(0.46, "warning"), "used")).toBe("$0.46 of $0.55 used");
    expect(headroomText(0.09, undefined, "used")).toBe("$0.09 left");
  });

  it("never flips the warning with the choice: near is read from what's used", () => {
    for (const show of ["remaining", "used"] as const) {
      expect(windowShare({ window: "weekly", usedPercent: 85 }, show).near).toBe(true);
      expect(windowShare({ window: "weekly", usedPercent: 15 }, show).near).toBe(false);
      expect(budgetShare(budget(0.46, "warning"), show).near).toBe(true);
      expect(budgetShare(budget(0.1, "ok"), show).near).toBe(false);
      expect(creditsShare(credits(0, 5), show).near).toBe(true);
      expect(creditsShare(credits(4.25, 5), show).near).toBe(false);
    }
  });
});

describe("plan windows", () => {
  it("label each window the same way for every plan, short ones first", () => {
    const windows = [
      "monthly Auto",
      "monthly API",
      "weekly Fable",
      "weekly",
      "5h",
      "monthly",
      "daily",
    ].map((window) => ({ window }));
    expect(byWindow(windows).map((w) => windowLabel(w.window))).toEqual([
      "5-hour",
      "Today",
      "This week",
      "This week · Fable",
      "This month",
      "This month · API",
      "This month · Auto",
    ]);
    expect(windowLabel("90m")).toBe("90-minute");
  });

  it("say a window that started over has reset, and how old the figures are", () => {
    const now = Date.parse("2026-12-21T15:00:00");
    const at = new Date("2026-12-21T14:40:00").toISOString();
    expect(resetText({ resetsAt: at, reset: true }, now)).toMatch(/^reset at /);
    expect(resetText({ resetsAt: new Date("2026-12-21T16:00:00").toISOString() }, now)).toMatch(
      /^resets /,
    );
    expect(ageText([new Date(now - 30_000).toISOString()], now)).toBeNull();
    expect(ageText([new Date(now - 3 * 60_000).toISOString(), undefined], now)).toBe(
      "as of 3 min ago",
    );
    expect(ageText([new Date(now - 5 * 3_600_000).toISOString()], now)).toBe("as of 5 hr ago");
    expect(ageText([undefined], now)).toBeNull();
  });
});
