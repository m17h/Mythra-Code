// What a result is held against (lifecycle.md §9.3). The bug this guards: "Base failed" (M4.4) fading
// to "out of date" as soon as the attempt's own files change.
import type { CheckRun } from "@mythra/protocol";
import { expect, it } from "vitest";
import { freshRun } from "./read.ts";

it("holds a run on the base against the base's files, and the attempt's against the attempt's", () => {
  const check = { check_version: 1, check_state: "approved" };
  const freshnessOn = (target: CheckRun["target"]) => {
    const run = { target, status: "failed", tree: "before", checkVersion: 1 } as CheckRun;
    return freshRun(check, run, { tree: "edited", behind: false }).freshness;
  };
  expect(freshnessOn("base")).toEqual({ state: "current" });
  expect(freshnessOn("attempt")).toEqual({ state: "stale", reasons: ["treeChanged"] });
});
