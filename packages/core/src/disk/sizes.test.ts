// What's measured again when, and what the measured sizes add up to (M4.6).
import { describe, expect, it } from "vitest";
import { isDue, MEASURE_AGAIN, NO_SIZES, type Size, settle, usageOf } from "./sizes.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const size = (bytes: number, agoMs: number, complete = true): Size => ({
  bytes,
  complete,
  at: NOW - agoMs,
});

describe("isDue", () => {
  const { worktree } = MEASURE_AGAIN;
  it.each<[string, Size | null, number, boolean]>([
    ["never measured", null, NOW, true],
    ["unchanged, an hour old", size(1, HOUR), NOW - 2 * HOUR, false],
    ["unchanged, a day old", size(1, 24 * HOUR), NOW - 48 * HOUR, true],
    ["changed since, 5 minutes old", size(1, 5 * MIN), NOW - MIN, false],
    ["changed since, 10 minutes old", size(1, 10 * MIN), NOW - MIN, true],
  ])("%s", (_, s, changedAt, due) => {
    expect(isDue(s, changedAt, NOW, worktree)).toBe(due);
  });
});

describe("the sizes together", () => {
  const w = (id: string, projectId: string) => ({ id, projectId, changedAt: NOW });
  const sizes = {
    ...NO_SIZES,
    worktrees: { gone: size(9, 0), a1: size(10, 0), a2: size(30, 0, false), a3: size(20, 0) },
    snapshots: { a: size(5, 0) },
    typical: { old: 7 },
  };
  const there = [w("a1", "a"), w("a2", "a"), w("a3", "a"), w("b1", "b")];

  it("forgets removed worktrees, but not what they usually took", () => {
    const next = settle(sizes, there);
    expect(Object.keys(next.worktrees)).toEqual(["a1", "a2", "a3"]);
    expect(next.typical).toEqual({ old: 7, a: 20 });
  });

  it("adds them up, with what isn't measured yet", () => {
    expect(usageOf(settle(sizes, there), there, true)).toMatchObject({
      worktrees: { count: 4, bytes: 60 },
      snapshots: { bytes: 5 },
      copies: { bytes: 0 },
      unmeasured: 1,
      atLeast: true,
      typicalBytes: 14, // between 7 and 20, rounded
      measuring: true,
      measuredAt: null,
    });
  });
});
