// Follow-up conditions, policy and status machine (followups.md §4). Each row guards a rule the
// engine relies on: a follow-up fires once, a cancel after its wake went out is refused, and the
// launch policy is enforced in the handler, not the prompt.
import { describe, expect, it } from "vitest";
import {
  type ChecksVerdict,
  type ClaimingWake,
  checksPassedMet,
  defaultCondition,
  dueMet,
  type FollowUpEvent,
  type FollowUpState,
  finishedAfterSeq,
  finishedMet,
  type LaunchPolicyInput,
  launchRefusal,
  reduceFollowUp,
  type WatchedFacts,
} from "./follow-up.ts";

const idle: WatchedFacts = {
  threadState: "open",
  liveTurn: false,
  queuedWork: false,
  activeChildren: false,
  lastEndedSeq: 1,
};

describe("follow-up conditions", () => {
  it.each<[string, Partial<WatchedFacts>, number, boolean]>([
    ["the counted run ended, nothing else to do", {}, 1, true],
    ["an earlier run ended, the counted one hasn't started", { lastEndedSeq: 1 }, 2, false],
    ["the run is still live", { liveTurn: true }, 1, false],
    ["a queued message will start next", { queuedWork: true }, 1, false],
    ["its own children are still working", { activeChildren: true }, 1, false],
    ["it never ran", { lastEndedSeq: null }, 1, false],
    ["it was archived before it ran", { threadState: "archived", lastEndedSeq: null }, 1, true],
    ["it was handed off mid-run", { threadState: "handedOff", liveTurn: true }, 1, true],
  ])("finished: %s → %s", (_, facts, afterSeq, met) => {
    expect(finishedMet(afterSeq, { ...idle, ...facts })).toBe(met);
  });

  it.each<[string, boolean, Partial<WatchedFacts>, ChecksVerdict | null, boolean]>([
    ["it finished and its checks passed", true, {}, "passed", true],
    ["its checks failed: it waits for a later pass", true, {}, "failed", false],
    ["it finished, its checks haven't settled yet", true, {}, null, false],
    ["checks passed for a run from before it was made", false, {}, "passed", false],
    ["checks passed but a queued message runs next", true, { queuedWork: true }, "passed", false],
    ["the project has no checks: finished is enough", true, {}, "noChecks", true],
    [
      "it was archived with failed checks: it won't run again",
      false,
      { threadState: "archived" },
      "failed",
      true,
    ],
  ])("checksPassed: %s", (_, endedSince, facts, checks, met) => {
    expect(checksPassedMet(endedSince, { ...idle, ...facts }, checks)).toBe(met);
  });

  it("counts the live run, or the next one when the thread is idle", () => {
    expect(finishedAfterSeq(3, 3)).toBe(3);
    expect(finishedAfterSeq(null, 3)).toBe(4);
  });

  it("is due at the exact millisecond, not before", () => {
    expect(dueMet(1_000, 999)).toBe(false);
    expect(dueMet(1_000, 1_000)).toBe(true);
  });

  it("falls back from checksPassed to finished only when the project has no checks to run", () => {
    expect(defaultCondition("checksPassed", false)).toEqual({ when: "finished", fellBack: true });
    expect(defaultCondition("checksPassed", true)).toEqual({
      when: "checksPassed",
      fellBack: false,
    });
    expect(defaultCondition("afterDelay", false)).toEqual({ when: "afterDelay", fellBack: false });
  });
});

describe("launch policy", () => {
  const base: LaunchPolicyInput = {
    agentsMayLaunch: true,
    openFollowUps: 0,
    maxPending: 2,
    withFollowUp: true,
    launcherChain: 0,
    maxChain: 3,
    launchesThisRun: 0,
    maxLaunchesPerRun: 12,
  };
  it.each<[string, Partial<LaunchPolicyInput>, ReturnType<typeof launchRefusal>]>([
    ["allowed", {}, null],
    ["the project turned launches off", { agentsMayLaunch: false }, "launch_disabled"],
    ["at the open follow-up limit", { openFollowUps: 2 }, "followup_limit"],
    [
      "at the limit, but launching without a follow-up",
      { openFollowUps: 2, withFollowUp: false },
      null,
    ],
    ["at the end of the launch chain", { launcherChain: 3 }, "depth_limit"],
    ["this run launched the most allowed", { launchesThisRun: 12 }, "run_launch_limit"],
  ])("%s → %s", (_, over, refusal) => {
    expect(launchRefusal({ ...base, ...over })).toBe(refusal);
  });
});

describe("follow-up status machine", () => {
  const st = (status: FollowUpState["status"], delivery: FollowUpState["delivery"]) => ({
    status,
    delivery,
  });
  const cancel = (wake: ClaimingWake): FollowUpEvent => ({ type: "cancel", by: "agent", wake });

  it.each<[string, FollowUpState, FollowUpEvent, FollowUpState | null, string[]]>([
    [
      "fires once from waiting",
      st("waiting", "none"),
      { type: "conditionMet", late: false },
      st("fired", "pending"),
      ["disarmTimer", "planWake"],
    ],
    ["never fires twice", st("fired", "pending"), { type: "conditionMet", late: false }, null, []],
    [
      "never fires once done",
      st("done", "delivered"),
      { type: "conditionMet", late: true },
      null,
      [],
    ],
    [
      "is claimed by a wake",
      st("fired", "pending"),
      { type: "claimed" },
      st("fired", "claimed"),
      [],
    ],
    ["is delivered", st("fired", "claimed"), { type: "delivered" }, st("done", "delivered"), []],
    ["can't be delivered unclaimed", st("fired", "pending"), { type: "delivered" }, null, []],
    ["is dismissed", st("fired", "claimed"), { type: "disposed" }, st("done", "disposed"), []],
    [
      "cancels while waiting",
      st("waiting", "none"),
      cancel(null),
      st("cancelled", "none"),
      ["disarmTimer"],
    ],
    [
      "cancels before a wake claims it",
      st("fired", "pending"),
      cancel(null),
      st("cancelled", "disposed"),
      [],
    ],
    [
      "cancels out of a planned wake",
      st("fired", "claimed"),
      cancel("planned"),
      st("cancelled", "disposed"),
      ["dropFromWake"],
    ],
    [
      "cancels out of a held wake",
      st("fired", "claimed"),
      cancel("held"),
      st("cancelled", "disposed"),
      ["dropFromWake"],
    ],
    ["refuses once its wake went out", st("fired", "claimed"), cancel("dispatched"), null, []],
    ["refuses when already done", st("done", "delivered"), cancel(null), null, []],
  ])("%s", (_, from, event, to, effects) => {
    const r = reduceFollowUp(from, event);
    if (to === null) {
      expect(r.ok).toBe(false);
      return;
    }
    expect(r.ok && r.state).toEqual(to);
    expect(r.ok && r.effects.map((x) => x.type)).toEqual(effects);
  });

  it("holds the wake of a follow-up that fired during recovery", () => {
    const r = reduceFollowUp(st("waiting", "none"), { type: "conditionMet", late: true });
    expect(r.ok && r.effects).toContainEqual({ type: "planWake", held: true });
  });
});
