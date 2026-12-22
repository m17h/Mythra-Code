// The disk budget check (M4.6): the engine refuses a sub-agent's worktree and a client warns before
// another attempt or a batch on the same answer.
import { describe, expect, it } from "vitest";
import { bytesText, type OverBudget, overBudgetText, overDiskBudget } from "./disk.ts";

const GB = 1024 ** 3;

/** 4 GB used: 3 GB of worktrees and 1 GB of snapshots. Project `a`'s worktrees take 1 GB each. */
const usage = {
  worktrees: { bytes: 3 * GB },
  copies: { bytes: 0 },
  snapshots: { bytes: GB },
  unmeasured: 0,
  typical: [{ projectId: "a", bytes: GB }],
  typicalBytes: (2 * GB) as number | null,
};
const more = (projectId: string, count: number) => ({ projectId, count });

describe("overDiskBudget", () => {
  it.each<[string, Partial<typeof usage>, number | undefined, [string, number], OverBudget | null]>(
    [
      ["no budget", {}, undefined, ["a", 50], null],
      ["fits exactly", {}, 5 * GB, ["a", 1], null],
      [
        "one more goes over",
        {},
        4.5 * GB,
        ["a", 1],
        { kind: "wouldBe", used: 4 * GB, budget: 4.5 * GB, adds: GB },
      ],
      [
        "a batch goes over",
        {},
        8 * GB,
        ["a", 10],
        { kind: "wouldBe", used: 4 * GB, budget: 8 * GB, adds: 10 * GB },
      ],
      // A project without a worktree yet: any project's usual size.
      [
        "another project's size",
        {},
        5 * GB,
        ["b", 1],
        { kind: "wouldBe", used: 4 * GB, budget: 5 * GB, adds: 2 * GB },
      ],
      [
        "over already",
        {},
        4 * GB,
        ["a", 1],
        { kind: "over", used: 4 * GB, budget: 4 * GB, adds: GB },
      ],
      // Nothing measured to go by: only what's there counts.
      ["nothing to go by", { typicalBytes: null }, 5 * GB, ["b", 9], null],
      // Two worktrees a batch just started count at the usual size until they're measured.
      [
        "not measured yet",
        { unmeasured: 2 },
        7 * GB,
        ["a", 0],
        { kind: "over", used: 8 * GB, budget: 7 * GB, adds: 0 },
      ],
    ],
  )("%s", (_, change, budget, [projectId, count], expected) => {
    expect(overDiskBudget({ ...usage, ...change }, budget, more(projectId, count))).toEqual(
      expected,
    );
  });

  it("says what it takes in words", () => {
    const over = overDiskBudget(usage, 4.5 * GB, more("a", 1));
    expect(over && overBudgetText(over)).toBe(
      "This would take about 1 GB more: Mythra's worktrees take about 4 GB of the 4.5 GB disk budget.",
    );
  });

  it("writes sizes so that two that differ read differently", () => {
    const sizes = [940, 12_400, 3.44 * 1024 ** 2, 86 * 1024 ** 2, 14.75 * GB, 15 * GB, 319.4 * GB];
    expect(sizes.map(bytesText)).toEqual([
      "940 B",
      "12 KB",
      "3.4 MB",
      "86 MB",
      "14.8 GB",
      "15 GB",
      "319 GB",
    ]);
  });
});
