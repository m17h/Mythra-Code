import { describe, expect, it } from "vitest";
import {
  type ChildTaskEvent,
  type ChildTaskState,
  type LaunchInput,
  launchChildTask,
  reduceChildTask,
} from "./child-task.ts";
import { must, types } from "./test-support.ts";

const task = (
  status: ChildTaskState["status"],
  o: Partial<ChildTaskState> = {},
): ChildTaskState => ({
  status,
  delivery: "none",
  launchApproval: "notRequired",
  paid: false,
  openRequests: 0,
  ...o,
});
const launch = (o: Partial<LaunchInput> = {}): LaunchInput => ({
  parentTurnStatus: "running",
  depthOk: true,
  fanoutOk: true,
  runLaunchesOk: true,
  billing: "subscription",
  billingAmbiguous: false,
  budgetReached: false,
  paidLaunchPolicy: "confirm",
  ...o,
});
const ended = (
  outcome: "completed" | "failed" | "interrupted",
  descendantsActive = false,
): ChildTaskEvent => ({
  type: "turnEnded",
  outcome,
  descendantsActive,
});
const SETTLE = ["recordResult", "planWake"];

describe("child tasks: launch (C1)", () => {
  it.each<[string, Partial<LaunchInput>, ChildTaskState["status"], string[]]>([
    ["subscription launches with a notice", {}, "queued", ["showNoticeCard", "startChildRun"]],
    [
      "paid + confirm waits for approval",
      { billing: "apiKey" },
      "awaitingLaunchApproval",
      ["openChildLaunchRequest"],
    ],
    [
      "unknown billing counts as paid",
      { billing: "unknown" },
      "awaitingLaunchApproval",
      ["openChildLaunchRequest"],
    ],
    [
      "paid + notify launches",
      { billing: "apiKey", paidLaunchPolicy: "notify" },
      "queued",
      ["showNoticeCard", "startChildRun"],
    ],
  ])("%s", (_, o, status, effects) => {
    const step = must(launchChildTask(launch(o)));
    expect(step.state.status).toBe(status);
    expect(types(step.effects)).toEqual(effects);
  });

  it.each<[Partial<LaunchInput>, string]>([
    [{ parentTurnStatus: "completed" }, "parent_not_active"],
    [{ depthOk: false }, "depth_limit"],
    [{ fanoutOk: false }, "fanout_limit"],
    [{ runLaunchesOk: false }, "run_launch_limit"],
    [{ billingAmbiguous: true }, "billing_ambiguous"],
    [{ billing: "apiKey", budgetReached: true }, "spending_limit"],
  ])("refuses %o with %s and creates no row", (o, code) => {
    const step = launchChildTask(launch(o));
    expect(step.ok ? null : step.rejection.code).toBe(code);
  });

  it("a subscription launch is not refused by a reached budget", () => {
    expect(launchChildTask(launch({ budgetReached: true })).ok).toBe(true);
  });
});

describe("child tasks: C2–C9", () => {
  const pendingApproval = task("awaitingLaunchApproval", { launchApproval: "pending", paid: true });
  it.each<[string, ChildTaskState, ChildTaskEvent, Partial<ChildTaskState>, string[]]>([
    [
      "C2 approved",
      pendingApproval,
      { type: "launchDecision", approved: true },
      { status: "queued", launchApproval: "approved" },
      ["startChildRun"],
    ],
    [
      "C2 denied",
      pendingApproval,
      { type: "launchDecision", approved: false },
      { status: "launchDenied", delivery: "pending" },
      SETTLE,
    ],
    [
      "C2 parent stop",
      pendingApproval,
      { type: "cancel", cause: "cascade", ceilingOk: true },
      { status: "launchDenied", delivery: "disposed", stopCause: "cascade" },
      ["expireChildLaunchRequest", "recordResult"],
    ],
    ["C3 starting", task("queued"), { type: "turnStarting" }, { status: "starting" }, []],
    ["C3 running", task("starting"), { type: "turnStarted" }, { status: "running" }, []],
    [
      "C4 approval",
      task("running"),
      { type: "requestOpened", kind: "approval" },
      { status: "blocked", openRequests: 1 },
      ["routeToParent"],
    ],
    [
      "C4 question goes to the parent too",
      task("running"),
      { type: "requestOpened", kind: "question" },
      { status: "blocked" },
      ["routeToParent"],
    ],
    [
      "C5",
      task("blocked", { openRequests: 1 }),
      { type: "requestSettled" },
      { status: "running", openRequests: 0 },
      [],
    ],
    [
      "C5 another still open",
      task("blocked", { openRequests: 2 }),
      { type: "requestSettled" },
      { status: "blocked", openRequests: 1 },
      [],
    ],
    [
      "C6",
      task("running"),
      ended("completed", true),
      { status: "waitingChildren", turnOutcome: "completed" },
      [],
    ],
    [
      "C7 completed",
      task("running"),
      ended("completed"),
      { status: "completed", delivery: "pending" },
      SETTLE,
    ],
    ["C7 failed", task("running"), ended("failed"), { status: "failed" }, SETTLE],
    [
      "C7 after subtree",
      task("waitingChildren", { turnOutcome: "failed" }),
      { type: "subtreeSettled" },
      { status: "failed" },
      SETTLE,
    ],
    [
      "F12 completion before start reply",
      task("starting"),
      ended("completed"),
      { status: "completed" },
      SETTLE,
    ],
    [
      "C7 already acknowledged: no wake",
      task("running", { delivery: "acknowledged" }),
      ended("completed"),
      { status: "completed", delivery: "acknowledged" },
      ["recordResult"],
    ],
    [
      "C8 tool cancel latches",
      task("running"),
      { type: "cancel", cause: "toolCancel", ceilingOk: true },
      { status: "running", stopPending: "toolCancel", delivery: "disposed" },
      ["stopChildTurn", "cascadeStop"],
    ],
    [
      "C8 then the turn ends",
      task("running", { stopPending: "toolCancel", delivery: "disposed" }),
      ended("interrupted"),
      { status: "cancelled", stopCause: "toolCancel", delivery: "disposed" },
      ["recordResult"],
    ],
    [
      "F17 Stop latched in starting",
      task("starting", { stopPending: "userStop" }),
      ended("interrupted"),
      { status: "interrupted", stopCause: "userStop", delivery: "pending" },
      SETTLE,
    ],
    [
      "C8 queued",
      task("queued"),
      { type: "cancel", cause: "cascade", ceilingOk: false },
      { status: "interrupted", stopCause: "cascade", delivery: "disposed" },
      ["stopChildTurn", "cascadeStop", "recordResult"],
    ],
    [
      "C8 user Stop wakes the parent",
      task("running"),
      { type: "cancel", cause: "userStop", ceilingOk: true },
      { stopPending: "userStop", delivery: "none" },
      ["stopChildTurn", "cascadeStop"],
    ],
    [
      "F18 cancel after the end",
      task("completed", { delivery: "pending" }),
      { type: "cancel", cause: "toolCancel", ceilingOk: true },
      { status: "completed", delivery: "pending" },
      [],
    ],
    [
      "F9 launch failed",
      task("queued"),
      { type: "launchFailed" },
      { status: "failed", stopCause: "launchFailed" },
      SETTLE,
    ],
    [
      "C9 ended by recovery",
      task("running"),
      { type: "engineRecovered", turnEnded: true },
      { status: "interrupted", stopCause: "engineRestart", delivery: "pending" },
      SETTLE,
    ],
    [
      "C9 starting, nothing sent yet: queued again with its turn",
      task("starting"),
      { type: "engineRecovered", turnEnded: false },
      { status: "queued" },
      [],
    ],
    [
      "C9 queued stays",
      task("queued"),
      { type: "engineRecovered", turnEnded: false },
      { status: "queued" },
      [],
    ],
    [
      "§4.2 acknowledge",
      task("completed", { delivery: "claimed" }),
      { type: "acknowledge" },
      { delivery: "acknowledged" },
      [],
    ],
    [
      "§4.2 reading a live task acknowledges nothing",
      task("running"),
      { type: "acknowledge" },
      { delivery: "none" },
      [],
    ],
    [
      "wake claims",
      task("completed", { delivery: "pending" }),
      { type: "wakeClaimed" },
      { delivery: "claimed" },
      [],
    ],
    [
      "wake accepted",
      task("completed", { delivery: "claimed" }),
      { type: "wakeAccepted" },
      { delivery: "delivered" },
      [],
    ],
    [
      "dismiss",
      task("completed", { delivery: "claimed" }),
      { type: "dispose" },
      { delivery: "disposed" },
      [],
    ],
  ])("%s", (_, from, event, to, effects) => {
    const step = must(reduceChildTask(from, event));
    expect(step.state).toMatchObject(to);
    expect(types(step.effects)).toEqual(effects);
  });

  it("C9 plans the wake held: no run starts by itself (I-C5)", () => {
    const step = must(
      reduceChildTask(task("running"), { type: "engineRecovered", turnEnded: true }),
    );
    expect(step.effects).toContainEqual({ type: "planWake", held: true });
  });

  it.each<[string, ChildTaskState, ChildTaskEvent, string]>([
    [
      "tool cancel outside the ceiling (F19)",
      task("running"),
      { type: "cancel", cause: "toolCancel", ceilingOk: false },
      "outside_ceiling",
    ],
    ["C5 while running", task("running"), { type: "requestSettled" }, "illegalTransition"],
    ["started twice", task("running"), { type: "turnStarted" }, "illegalTransition"],
    [
      "a terminal task never reopens (I-C7)",
      task("completed"),
      { type: "turnStarting" },
      "illegalTransition",
    ],
  ])("rejects %s", (_, from, event, code) => {
    const step = reduceChildTask(from, event);
    expect(step.ok ? null : step.rejection.code).toBe(code);
  });
});
