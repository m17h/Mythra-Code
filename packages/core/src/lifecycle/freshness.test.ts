import { describe, expect, it } from "vitest";
import { type FreshnessInput, freshness } from "./freshness.ts";

describe("freshness (lifecycle.md §9.3)", () => {
  const check = { ranVersion: 2, version: 2, state: "approved" as const };
  const base: FreshnessInput = { liveTree: "t1", resultTree: "t1", check };
  it.each<[string, Partial<FreshnessInput>, unknown]>([
    ["current", {}, { state: "current" }],
    ["the files are being read", { liveTree: null }, { state: "unknown" }],
    [
      "being read, but stale whatever they hold",
      { liveTree: null, check: { ...check, version: 3 } },
      { state: "stale", reasons: ["definitionChanged"] },
    ],
    ["tree changed", { liveTree: "t2" }, { state: "stale", reasons: ["treeChanged"] }],
    [
      "new check version",
      { check: { ...check, version: 3 } },
      { state: "stale", reasons: ["definitionChanged"] },
    ],
    [
      "definition not approved",
      { check: { ...check, state: "needsReapproval" } },
      { state: "stale", reasons: ["definitionChanged"] },
    ],
    [
      "criterion changed",
      { criterion: { judgedVersion: 1, version: 2 } },
      { state: "stale", reasons: ["criterionChanged"] },
    ],
    [
      "base changed",
      { reproduction: { baseResultTree: "b1", taskBaseTree: "b2" } },
      { state: "stale", reasons: ["baseChanged"] },
    ],
    [
      "tree and definition",
      { liveTree: "t9", check: { ...check, version: 3 } },
      { state: "stale", reasons: ["treeChanged", "definitionChanged"] },
    ],
  ])("%s", (_, o, want) => {
    expect(freshness({ ...base, ...o })).toEqual(want);
  });
});
