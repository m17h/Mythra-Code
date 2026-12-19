import { describe, expect, it } from "vitest";
import {
  KILLED_EXIT_CODE,
  type RunSessionEvent,
  type RunSessionState,
  reduceRunSession,
  reduceTerminal,
  type StartRunInput,
  startRunSession,
  type TerminalEvent,
  type TerminalState,
} from "./run-session.ts";
import { must, types } from "./test-support.ts";

const rs = (status: RunSessionState["status"], hasSetup = true): RunSessionState => ({
  status,
  hasSetup,
});
const start = (o: Partial<StartRunInput> = {}): StartRunInput => ({
  by: "user",
  projectTrusted: true,
  runCommandSet: true,
  activeSessionOnCheckout: false,
  hasSetup: true,
  accessLevel: "ask",
  threadGrant: false,
  ...o,
});

describe("Run sessions (lifecycle.md §7)", () => {
  it.each<[string, Partial<StartRunInput>, RunSessionState["status"], string[]]>([
    ["S1 with setup", {}, "preparing", ["acquireSharedLease", "spawnSetup"]],
    ["S1 without setup", { hasSetup: false }, "running", ["acquireSharedLease", "spawnRun"]],
    ["S2 needs approval", { by: "agent" }, "awaitingApproval", ["openRunControlRequest"]],
    [
      "S2 full access",
      { by: "agent", accessLevel: "full" },
      "preparing",
      ["acquireSharedLease", "spawnSetup"],
    ],
    [
      "S2 thread grant",
      { by: "agent", threadGrant: true },
      "preparing",
      ["acquireSharedLease", "spawnSetup"],
    ],
  ])("%s", (_, o, status, effects) => {
    const step = must(startRunSession(start(o)));
    expect(step.state.status).toBe(status);
    expect(types(step.effects)).toEqual(effects);
  });

  it.each<[string, Partial<StartRunInput>, string]>([
    ["untrusted project (I-S2)", { projectTrusted: false }, "PROJECT_UNTRUSTED"],
    ["no run command", { runCommandSet: false }, "guardFailed"],
    ["second session on the checkout (I-S1)", { activeSessionOnCheckout: true }, "guardFailed"],
  ])("S1 refuses: %s", (_, o, code) => {
    const step = startRunSession(start(o));
    expect(step.ok ? null : step.rejection.code).toBe(code);
  });

  it.each<[string, RunSessionState, RunSessionEvent, Partial<RunSessionState>, string[]]>([
    [
      "S3 approved",
      rs("awaitingApproval"),
      { type: "approval", approved: true },
      { status: "preparing" },
      ["acquireSharedLease", "spawnSetup"],
    ],
    [
      "S3 rejected",
      rs("awaitingApproval"),
      { type: "approval", approved: false },
      { status: "removed" },
      ["toolResult"],
    ],
    ["S4", rs("preparing"), { type: "setupExited", code: 0 }, { status: "running" }, ["spawnRun"]],
    [
      "S5 exit code",
      rs("preparing"),
      { type: "setupExited", code: 2 },
      { status: "failed", failedPhase: "setup" },
      ["releaseSharedLease"],
    ],
    [
      "S5 spawn",
      rs("preparing"),
      { type: "spawnFailed" },
      { status: "failed", failedPhase: "setup" },
      ["releaseSharedLease"],
    ],
    [
      "S6 preparing",
      rs("preparing"),
      { type: "stop" },
      { status: "stopping" },
      ["sendCtrlBreak", "armTimer"],
    ],
    [
      "S6 running",
      rs("running"),
      { type: "stop" },
      { status: "stopping" },
      ["sendCtrlBreak", "armTimer"],
    ],
    [
      "S7",
      rs("stopping"),
      { type: "processExited", code: 0 },
      { status: "exited", exitCode: 0 },
      ["releaseSharedLease"],
    ],
    [
      "S8",
      rs("stopping"),
      { type: "timer", name: "T_runStopGrace" },
      { status: "exited", exitCode: KILLED_EXIT_CODE },
      ["closeJobObject", "releaseSharedLease"],
    ],
    [
      "S9",
      rs("running"),
      { type: "processExited", code: 1 },
      { status: "exited", exitCode: 1 },
      ["releaseSharedLease"],
    ],
    [
      "S10",
      rs("running"),
      { type: "spawnFailed" },
      { status: "failed", failedPhase: "spawn" },
      ["releaseSharedLease"],
    ],
    ["S11 running", rs("running"), { type: "engineStopped" }, { status: "lost" }, []],
    [
      "S11 awaiting approval",
      rs("awaitingApproval"),
      { type: "engineStopped" },
      { status: "lost" },
      [],
    ],
    [
      "S12",
      rs("running"),
      { type: "restart" },
      { status: "stopping" },
      ["sendCtrlBreak", "armTimer", "startReplacementSession"],
    ],
    [
      "stale grace timer",
      rs("exited"),
      { type: "timer", name: "T_runStopGrace" },
      { status: "exited" },
      [],
    ],
  ])("%s", (_, from, event, to, effects) => {
    const step = must(reduceRunSession(from, event));
    expect(step.state).toMatchObject(to);
    expect(types(step.effects)).toEqual(effects);
  });

  it.each<[string, RunSessionState, RunSessionEvent]>([
    ["stop an exited session", rs("exited"), { type: "stop" }],
    ["restart while stopping", rs("stopping"), { type: "restart" }],
    ["approve a running session", rs("running"), { type: "approval", approved: true }],
  ])("rejects %s", (_, from, event) => {
    expect(reduceRunSession(from, event).ok).toBe(false);
  });
});

describe("terminal sessions (lifecycle.md §7)", () => {
  it.each<[TerminalState["status"], TerminalEvent, TerminalState["status"], string[]]>([
    ["opening", { type: "opened" }, "open", []],
    ["open", { type: "exited", code: 0 }, "exited", ["releaseSharedLease"]],
    ["open", { type: "close" }, "closed", ["killPtyTree", "releaseSharedLease"]],
    ["opening", { type: "close" }, "closed", ["killPtyTree", "releaseSharedLease"]],
    ["open", { type: "engineStopped" }, "closed", []],
  ])("%s --%o--> %s", (from, event, to, effects) => {
    const step = must(reduceTerminal({ status: from }, event));
    expect(step.state.status).toBe(to);
    expect(types(step.effects)).toEqual(effects);
  });

  it("does not reopen a closed terminal", () => {
    expect(reduceTerminal({ status: "closed" }, { type: "opened" }).ok).toBe(false);
  });
});
