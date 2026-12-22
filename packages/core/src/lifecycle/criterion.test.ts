import { describe, expect, it } from "vitest";
import {
  type CriterionEvent,
  type CriterionState,
  claimsCriterion,
  reduceCriterion,
  verdictOfRun,
} from "./criterion.ts";
import { must, types } from "./test-support.ts";

const statement: CriterionState = {
  kind: "statement",
  text: "One call after reload",
  version: 1,
  removed: false,
  checkId: null,
};
const command: CriterionState = { ...statement, kind: "command", text: "pnpm test", checkId: "c1" };
const now = { attempt: "open", sameTree: true } as const;

describe("done criteria (lifecycle.md §9.4)", () => {
  it.each<[string, CriterionState, CriterionEvent, Partial<CriterionState>, string[]]>([
    [
      "V2 a new text is a new version",
      statement,
      { type: "edit", text: "One call", checkId: null },
      { text: "One call", version: 2 },
      ["keepVersion"],
    ],
    [
      "V2 the same text changes nothing",
      command,
      { type: "edit", text: "pnpm test", checkId: "c1" },
      { version: 1 },
      [],
    ],
    [
      "V2 a new check lets go of the old one",
      command,
      { type: "edit", text: "pnpm e2e", checkId: "c2" },
      { version: 2, checkId: "c2" },
      ["keepVersion", "releaseCheck"],
    ],
    ["V3", command, { type: "remove" }, { removed: true, version: 1 }, ["releaseCheck"]],
    ["V5", statement, { type: "signOff", ...now }, { version: 1 }, ["addVerdict"]],
    ["V6", command, { type: "override", failing: true, ...now }, {}, ["addVerdict"]],
    [
      "V7",
      statement,
      { type: "revoke", status: "signedOff", revoked: false },
      {},
      ["revokeVerdict"],
    ],
  ])("%s", (_, from, event, to, effects) => {
    const step = must(reduceCriterion(from, event));
    expect(step.state).toMatchObject(to);
    expect(types(step.effects)).toEqual(effects);
  });

  it.each<[string, CriterionState, CriterionEvent, string, string]>([
    [
      "a sign-off can't prove a command",
      command,
      { type: "signOff", ...now },
      "INVALID_STATE",
      "command",
    ],
    [
      "a sign-off for files that changed since",
      statement,
      { type: "signOff", ...now, sameTree: false },
      "STALE_EVIDENCE",
      "current",
    ],
    [
      "a sign-off on a handed-off attempt",
      statement,
      { type: "signOff", ...now, attempt: "handedOff" },
      "INVALID_STATE",
      "handedOff",
    ],
    [
      "an override of what doesn't fail now",
      command,
      { type: "override", failing: false, ...now },
      "INVALID_STATE",
      "notFailed",
    ],
    [
      "an override of a statement",
      statement,
      { type: "override", failing: true, ...now },
      "INVALID_STATE",
      "notFailed",
    ],
    [
      "taking back a check's result",
      command,
      { type: "revoke", status: "failed", revoked: false },
      "INVALID_STATE",
      "failed",
    ],
    [
      "taking back twice",
      statement,
      { type: "revoke", status: "signedOff", revoked: true },
      "INVALID_STATE",
      "revoked",
    ],
    [
      "anything on a removed one",
      { ...statement, removed: true },
      { type: "edit", text: "x", checkId: null },
      "INVALID_STATE",
      "removed",
    ],
  ])("refuses %s", (_, from, event, code, state) => {
    const step = reduceCriterion(from, event);
    expect(step.ok ? null : [step.rejection.code, step.rejection.from]).toEqual([code, state]);
  });

  it("V4 takes only a result of its own check, at its version, on the attempt", () => {
    const run = { checkId: "c1", checkVersion: 2, target: "attempt", status: "passed" } as never;
    const says = (c: CriterionState, o: object = {}) =>
      verdictOfRun(c, { version: 2 }, Object.assign({}, run, o));
    expect(says(command)).toBe("passed");
    expect(says(command, { status: "failed" })).toBe("failed");
    // The attempt changed its tests (M4.4): it can still fail, and a pass has to be looked at.
    const needsReview = [{ kind: "testsModified", paths: ["a.test.ts"] }];
    expect(says(command, { status: "failed", needsReview })).toBe("failed");
    for (const o of [
      { needsReview },
      { status: "timedOut" },
      { status: "errored" },
      { status: "cancelled" },
      { checkVersion: 1 },
      { checkId: "c9" },
      { target: "base" },
    ]) {
      expect(says(command, o), JSON.stringify(o)).toBeNull();
    }
    expect(says({ ...command, removed: true })).toBeNull();
  });

  it("V8 finds a criterion the agent says it verified, whole words only", () => {
    expect(claimsCriterion("One call after reload.", ["Checked: one call after reload"])).toBe(
      true,
    );
    expect(claimsCriterion("test", ["Read the latest notes"])).toBe(false);
    expect(claimsCriterion("…", ["anything"])).toBe(false);
  });
});
