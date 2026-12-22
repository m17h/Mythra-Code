// What the Receipt says of a reproduction check (product.md §2.7, M4.4). The bug this guards: a pass
// shown as proof when the attempt changed its tests, when the files changed since, or when the
// problem was never there.
import { describe, expect, it } from "vitest";
import { reproChecks, testsTouched, verdict } from "./repro.ts";

const run = (status: string, more: object = {}) => ({ status, ...more }) as never;
const FLAGGED = { needsReview: [{ kind: "testsModified", paths: ["a.test.ts"] }] };
const OLD = { freshness: { state: "stale", reasons: ["treeChanged"] } };

describe("verdict", () => {
  it.each([
    ["fails before, passes now", run("failed"), run("passed"), "passed"],
    ["hung before, passes now", run("timedOut"), run("passed"), "passed"],
    ["passes now, but its tests were changed", run("failed"), run("passed", FLAGGED), "unverified"],
    ["passed before the files changed", run("failed"), run("passed", OLD), "unverified"],
    ["passes on both", run("passed"), run("passed"), "unverified"],
    ["nothing to compare with", run("errored"), run("passed"), "unverified"],
    ["still fails", run("failed"), run("failed"), "failed"],
    ["broken by the attempt", run("passed"), run("failed"), "failed"],
    ["stopped", run("failed"), run("cancelled"), "unverified"],
    ["not run here", run("failed"), undefined, "unverified"],
    ["under way", run("failed"), run("preparing"), "working"],
  ])("%s", (_name, base, own, glyph) => {
    expect(verdict(base, own).glyph).toBe(glyph);
  });
});

it("doesn't count the runs of an older version of a check", () => {
  const def = { id: "c", version: 2, kind: "reproduction", taskId: "t" };
  const runs = [
    { id: "r1", checkId: "c", checkVersion: 1, target: "attempt" },
    { id: "r2", checkId: "c", checkVersion: 2, target: "base" },
  ];
  const checks = reproChecks(
    { taskId: "t", reproRunIds: ["r1", "r2"] } as never,
    new Map(runs.map((r) => [r.id, r])) as never,
    new Map([["c", def]]) as never,
  );
  expect(checks).toEqual([{ checkId: "c", def, base: runs[1], own: undefined }]);
});

it("names what an attempt did to tests, and nothing else", () => {
  const risk = (kind: string, ...paths: string[]) => ({ kind, paths });
  const risks = [
    risk("testsDeleted", "a"),
    risk("dependencyChanged", "b"),
    risk("testsModified", "a", "c"),
  ];
  expect(testsTouched(risks as never)).toEqual({ did: "deleted and changed", paths: ["a", "c"] });
  expect(testsTouched([risk("dependencyChanged", "b")] as never)).toBeNull();
});
