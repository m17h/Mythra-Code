// What the Receipt says of a reproduction check (product.md §2.7, M4.4). The bug this guards: a pass
// shown as proof when the attempt changed its tests, when the files changed since, or when the
// problem was never there. And one that is proof held back for an edit to a script that never ran.
import { describe, expect, it } from "vitest";
import { reproChecks, testsTouched, touched, verdict } from "./repro.ts";

const run = (status: string, more: object = {}) => ({ status, ...more }) as never;
const FLAGGED = { needsReview: [{ kind: "testsModified", paths: ["a.test.ts"] }] };
const OLD = { freshness: { state: "stale", reasons: ["treeChanged"] } };
const REPLACED = { replacedScripts: ["repro.mjs"] };

describe("verdict", () => {
  it.each([
    ["fails before, passes now", run("failed"), run("passed"), "passed"],
    ["hung before, passes now", run("timedOut"), run("passed"), "passed"],
    ["passes now, but its tests were changed", run("failed"), run("passed", FLAGGED), "unverified"],
    ["passes now, only its script edited", run("failed"), run("passed", REPLACED), "passed"],
    ["both", run("failed"), run("passed", { ...REPLACED, ...FLAGGED }), "unverified"],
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

// The flag stays beside a pass that counts, and never says so of one that doesn't.
it("says which version of the script ran, and that the pass counts only when it does", () => {
  const texts = (more: object) => {
    const own = run("passed", more);
    const counts = verdict(run("failed"), own).glyph === "passed";
    return touched(own, counts).map((t) => [t.text, t.paths, t.scripts]);
  };
  const edited = "Edited this check's script. The version you approved ran instead";
  expect(texts(REPLACED)).toEqual([[`${edited}, so the pass counts`, ["repro.mjs"], true]]);
  expect(texts({ ...REPLACED, ...FLAGGED })).toEqual([
    [edited, ["repro.mjs"], true],
    ["Changed tests", ["a.test.ts"], false],
  ]);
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
  expect(testsTouched(risks as never, [])).toEqual({
    did: "deleted and changed",
    paths: ["a", "c"],
  });
  expect(testsTouched([risk("dependencyChanged", "b")] as never, [])).toBeNull();
});

// In the acceptance demo (M4.9) an attempt that rewrote what a test expects and one that added tests
// beside its fix read the same: both "changed tests".
it("tells adding to tests from changing what was there", () => {
  const did = (file: object, risk: object = {}) => {
    const risks = [{ kind: "testsModified", paths: ["a.test.js"], ...risk }];
    const files = [{ path: "a.test.js", status: "modified", binary: false, ...file }];
    return testsTouched(risks as never, files as never)?.did;
  };
  expect(did({ insertions: 13, deletions: 0 })).toBe("added lines to");
  expect(did({ insertions: 2, deletions: 2 })).toBe("changed");
  // Moved, a test may not run any more. A list that was cut hides files.
  expect(did({ status: "renamed", insertions: 0, deletions: 0 })).toBe("changed");
  expect(did({ insertions: 13, deletions: 0 }, { detail: "12 files" })).toBe("changed");
});
