import { describe, expect, it } from "vitest";
import {
  type CheckRunEvent,
  type CheckRunState,
  type DefinitionEvent,
  type DefinitionState,
  type FreshnessInput,
  freshness,
  needsBaseRun,
  queueCheckRun,
  reduceCheckRun,
  reduceDefinition,
} from "./check-run.ts";
import { must, types } from "./test-support.ts";

const run = (status: CheckRunState["status"], o: Partial<CheckRunState> = {}): CheckRunState => ({
  status,
  leaseHeld: status !== "queued",
  ...o,
});

describe("check runs (lifecycle.md §9.1)", () => {
  it("K1 queues only an approved check on a trusted project with an idle writer group", () => {
    const ok = { projectTrusted: true, definition: "approved" as const, writerGroupIdle: true };
    expect(types(must(queueCheckRun(ok)).effects)).toEqual(["acquireLease"]);
    const codes = [
      queueCheckRun({ ...ok, projectTrusted: false }),
      queueCheckRun({ ...ok, definition: "needsReapproval" }),
      queueCheckRun({ ...ok, writerGroupIdle: false }),
    ].map((s) => (s.ok ? null : s.rejection.code));
    expect(codes).toEqual(["PROJECT_UNTRUSTED", "guardFailed", "guardFailed"]);
  });

  it.each<[string, CheckRunState, CheckRunEvent, Partial<CheckRunState>, string[]]>([
    [
      "K2",
      run("queued"),
      { type: "leaseAcquired" },
      { status: "preparing", leaseHeld: true },
      ["captureSnapshot"],
    ],
    [
      "K3",
      run("preparing"),
      { type: "prepared", tree: "t1", inputsMatch: true },
      { status: "running", tree: "t1" },
      ["spawnCheck", "armTimer"],
    ],
    [
      "K4",
      run("preparing"),
      { type: "prepared", tree: "t1", inputsMatch: false },
      { status: "cancelled", leaseHeld: false },
      ["releaseLease", "markDefinitionNeedsReapproval", "addDeskEntry"],
    ],
    [
      "K5",
      run("running", { tree: "t1" }),
      { type: "processExited", code: 0 },
      { status: "verifying", exitCode: 0 },
      ["captureSnapshot"],
    ],
    [
      "K6 passed",
      run("verifying", { tree: "t1", exitCode: 0 }),
      { type: "verified", treeAfter: "t1", mutatedFiles: [] },
      { status: "passed", mutated: false, leaseHeld: false },
      ["releaseLease", "updateReceipt"],
    ],
    [
      "K6 failed, mutated",
      run("verifying", { tree: "t1", exitCode: 1 }),
      { type: "verified", treeAfter: "t2", mutatedFiles: ["a.ts"] },
      { status: "failed", mutated: true, mutatedFiles: ["a.ts"] },
      ["releaseLease", "updateReceipt"],
    ],
    [
      "K7",
      run("running"),
      { type: "timer", name: "T_checkTimeout" },
      { status: "timedOut", leaseHeld: false },
      ["killJob", "releaseLease"],
    ],
    [
      "K8 queued",
      run("queued"),
      { type: "cancel", reason: "user" },
      { status: "cancelled", cancelReason: "user" },
      [],
    ],
    [
      "K8 preparing",
      run("preparing"),
      { type: "cancel", reason: "superseded" },
      { status: "cancelled", cancelReason: "superseded" },
      ["releaseLease"],
    ],
    [
      "K8 running",
      run("running"),
      { type: "cancel", reason: "user" },
      { status: "cancelled" },
      ["killJob", "releaseLease"],
    ],
    [
      "K9",
      run("running"),
      { type: "spawnFailed" },
      { status: "errored", leaseHeld: false },
      ["releaseLease"],
    ],
    [
      "K10",
      run("verifying"),
      { type: "engineStopped" },
      { status: "cancelled", cancelReason: "engineStopped" },
      [],
    ],
    [
      "stale timeout",
      run("passed", { leaseHeld: false }),
      { type: "timer", name: "T_checkTimeout" },
      { status: "passed" },
      [],
    ],
  ])("%s", (_, from, event, to, effects) => {
    const step = must(reduceCheckRun(from, event));
    expect(step.state).toMatchObject(to);
    expect(types(step.effects)).toEqual(effects);
  });

  it("rejects a cancel after the result", () => {
    expect(reduceCheckRun(run("passed"), { type: "cancel", reason: "user" }).ok).toBe(false);
  });
});

describe("check definitions (lifecycle.md §9.2)", () => {
  it.each<[DefinitionState, DefinitionEvent, DefinitionState | null]>([
    ["approved", { type: "changed" }, "needsReapproval"],
    ["approved", { type: "saved" }, "approved"],
    ["needsReapproval", { type: "reapprove" }, "approved"],
    ["approved", { type: "setEnabled", enabled: false }, "disabled"],
    ["disabled", { type: "setEnabled", enabled: true }, "approved"],
    ["needsReapproval", { type: "setEnabled", enabled: true }, null],
    ["approved", { type: "reapprove" }, null],
  ])("%s --%o--> %s", (from, event, to) => {
    const step = reduceDefinition(from, event);
    expect(step.ok ? step.state : null).toBe(to);
  });
});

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

  it("K11 needs a base run only when none is cached for (baseTree, checkVersion)", () => {
    const cache = new Set(["b1:2"]);
    expect(needsBaseRun(cache, "b1", 2)).toBe(false);
    expect(needsBaseRun(cache, "b1", 3)).toBe(true);
  });
});
