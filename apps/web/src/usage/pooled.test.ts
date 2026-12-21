// Plan limits pooled across accounts (M3.38): capacities add up, the soonest reset shows, and a
// window only some accounts report pools only those and says so.
import { describe, expect, it } from "vitest";
import { distinctSignIns, type PoolLimit, pooledShare, poolWindows } from "./pooled.ts";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const w = (
  window: string,
  usedPercent: number | null,
  resetsAt?: string,
  account?: string,
): PoolLimit => ({
  provider: "claude",
  window,
  usedPercent,
  ...(resetsAt ? { resetsAt } : {}),
  ...(account ? { account } : {}),
});

describe("pooled plan limits", () => {
  it("adds capacities and use, and shows the soonest reset ahead", () => {
    const limits = [
      w("5h", 30, "2026-12-21T15:00:00Z"),
      w("5h", 20, "2026-12-21T13:30:00Z", "work"),
      // Another provider, and a reset already behind, count for nothing here.
      { ...w("5h", 90, "2026-12-21T12:30:00Z", "work"), provider: "codex" },
      w("weekly", 100, "2026-12-21T11:00:00Z", "work"),
      w("weekly", 60, "2026-12-24T09:00:00Z"),
    ];
    const pooled = poolWindows(limits, "claude", ["main", "work"], NOW);
    const five = pooled.find((p) => p.window === "5h");
    expect(five).toMatchObject({
      accounts: ["main", "work"],
      partial: false,
      capacity: 200,
      used: 50,
      resetsAt: "2026-12-21T13:30:00.000Z",
    });
    expect(pooledShare(five ?? ({} as never), "remaining")).toEqual({
      text: "150% left of 200%",
      fill: 75,
      near: false,
    });
    expect(pooledShare(five ?? ({} as never), "used")).toEqual({
      text: "50% of 200% used",
      fill: 25,
      near: false,
    });
    const week = pooled.find((p) => p.window === "weekly");
    expect(week).toMatchObject({ used: 160, resetsAt: "2026-12-24T09:00:00.000Z" });
    expect(pooledShare(week ?? ({} as never), "remaining")).toMatchObject({
      text: "40% left of 200%",
      near: true,
    });
  });

  it("pools a window only some accounts report over those only, and says so", () => {
    const limits = [
      w("5h", 10, undefined, "work"),
      w("5h", 10),
      w("weekly Fable", 22, "2026-12-25T00:00:00Z"),
      // Not reported (no figure): not pooled.
      w("weekly Fable", null, undefined, "work"),
      // An account that isn't signed in on a plan is not in the pool.
      w("5h", 99, undefined, "keyed"),
    ];
    const pooled = poolWindows(limits, "claude", ["main", "work"], NOW);
    expect(pooled.map((p) => [p.window, p.accounts, p.partial, p.capacity, p.used])).toEqual([
      ["5h", ["main", "work"], false, 200, 20],
      ["weekly Fable", ["main"], true, 100, 22],
    ]);
  });

  it("counts two folders signed in as the same person once, so the plan isn't doubled", () => {
    const accounts = [
      { id: "main", email: "sam@example.com" },
      { id: "work", email: "Sam@Acme.example" },
      { id: "side", email: "sam@acme.example " },
      { id: "other" },
    ];
    expect(distinctSignIns(accounts).map((a) => a.id)).toEqual(["main", "work", "other"]);
  });
});
