// Invariant tests: enumerate every reachable state of the lease, child-task, wake, Run session,
// check-run and engine machines and check the invariants lifecycle.md / subagents.md list.
import { makeId } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { type CheckRunEvent, isCheckLive, reduceCheckRun } from "./check-run.ts";
import {
  type ChildTaskEvent,
  isChildTerminal,
  launchChildTask,
  reduceChildTask,
} from "./child-task.ts";
import { drained, type EngineEvent, isIdle, reduceEngine, type WorkSnapshot } from "./engine.ts";
import { FREE_LEASE, type LeaseEvent, type LeaseHolder, reduceLease } from "./lease.ts";
import {
  type RunSessionEvent,
  reduceRunSession,
  terminal as runTerminal,
  startRunSession,
} from "./run-session.ts";
import { explore, must, types } from "./test-support.ts";
import { reduceWake, type WakeEvent, type WakeState } from "./wake.ts";

// ── Leases ─────────────────────────────────────────────────────────────────────────────────────

const thA = makeId("ThreadId", "a");
const thB = makeId("ThreadId", "b");
const HOLDERS: LeaseHolder[] = [
  { kind: "turn", turnId: makeId("TurnId", "a1"), groupThreadId: thA },
  { kind: "turn", turnId: makeId("TurnId", "c1"), groupThreadId: thA },
  { kind: "turn", turnId: makeId("TurnId", "b1"), groupThreadId: thB },
  { kind: "checkRun", checkRunId: makeId("CheckRunId", "k1"), threadId: thA },
  { kind: "gitOp", op: "keep", opId: "op1" },
  { kind: "gitOp", op: "handoff", opId: "op2" },
];
const proc = { pid: 7, startTime: "s", exePath: "C:/p.exe" };
const LEASE_EVENTS: LeaseEvent[] = [
  ...HOLDERS.map((holder) => ({ type: "acquire", holder }) as const),
  ...["trn_a1", "trn_c1", "trn_b1", "chr_k1", "op1", "op2"].map(
    (holderId) => ({ type: "release", holderId }) as const,
  ),
  { type: "recoveredAliveWriter", process: proc, threadIds: [thA] },
  { type: "recoveredWriterGone" },
  { type: "quarantineCheck", processAlive: true },
  { type: "quarantineCheck", processAlive: false },
  { type: "terminate", processAlive: true },
  {
    type: "handoff",
    sourceGroupIdle: true,
    targetThreadId: thB,
    targetTurnId: makeId("TurnId", "b1"),
  },
];
const leases = explore([FREE_LEASE], () => LEASE_EVENTS, reduceLease);

describe("lease invariants over every reachable state", () => {
  it("I-L1/I-L2: one writer, and a turn group holds only its own thread's turns", () => {
    const groupOf: Record<string, string> = { trn_a1: thA, trn_c1: thA, trn_b1: thB };
    for (const s of leases.states) {
      if (s.state !== "held") {
        expect(s.writer).toBeUndefined();
        continue;
      }
      expect(s.members.length).toBeGreaterThan(0);
      if (s.writer?.kind === "turnGroup") {
        for (const m of s.members) expect(groupOf[m]).toBe(s.writer.threadId);
      } else {
        expect(s.members).toHaveLength(1);
      }
    }
  });

  it("I-L4: a quarantined checkout is freed only once ownership is established", () => {
    for (const e of leases.edges) {
      if (e.from.state !== "quarantined" || !e.step.ok || e.step.state.state === "quarantined")
        continue;
      expect(e.event).toSatisfy(
        (ev: LeaseEvent) =>
          ev.type === "terminate" || (ev.type === "quarantineCheck" && !ev.processAlive),
      );
    }
  });

  it("L6: another writer never displaces the holder, except a check giving way to its thread (L5)", () => {
    for (const e of leases.edges) {
      if (e.event.type !== "acquire" || e.from.state !== "held" || !e.step.ok) continue;
      const changed = JSON.stringify(e.step.state.writer) !== JSON.stringify(e.from.writer);
      if (changed) expect(e.from.writer?.kind).toBe("checkRun");
    }
  });
});

// ── Child tasks ────────────────────────────────────────────────────────────────────────────────

const CHILD_EVENTS: ChildTaskEvent[] = [
  { type: "launchDecision", approved: true },
  { type: "launchDecision", approved: false },
  { type: "turnStarting" },
  { type: "turnStarted" },
  { type: "launchFailed" },
  { type: "requestOpened", kind: "question" },
  { type: "requestSettled" },
  { type: "turnEnded", outcome: "completed", descendantsActive: false },
  { type: "turnEnded", outcome: "interrupted", descendantsActive: true },
  { type: "turnEnded", outcome: "abandoned", descendantsActive: false },
  { type: "subtreeSettled" },
  { type: "cancel", cause: "toolCancel", ceilingOk: true },
  { type: "cancel", cause: "cascade", ceilingOk: true },
  { type: "cancel", cause: "userStop", ceilingOk: true },
  { type: "acknowledge" },
  { type: "wakeClaimed" },
  { type: "wakeAccepted" },
  { type: "dispose" },
  { type: "engineRecovered", turnEnded: true },
];
const launchBase = {
  parentTurnStatus: "running",
  depthOk: true,
  fanoutOk: true,
  runLaunchesOk: true,
  billingAmbiguous: false,
  budgetReached: false,
  paidLaunchPolicy: "confirm",
} as const;
const children = explore(
  [
    must(launchChildTask({ ...launchBase, billing: "subscription" })).state,
    must(launchChildTask({ ...launchBase, billing: "apiKey" })).state,
  ],
  // Two open requests are enough to cover C4/C5; more only grows the counter.
  (s) => CHILD_EVENTS.filter((e) => e.type !== "requestOpened" || s.openRequests < 2),
  reduceChildTask,
);

describe("child-task invariants over every reachable state", () => {
  it("reaches every task status", () => {
    expect(new Set(children.states.map((s) => s.status)).size).toBe(11);
  });

  it("I-C7: a terminal task never reopens", () => {
    for (const e of children.edges) {
      if (isChildTerminal(e.from.status) && e.step.ok)
        expect(e.step.state.status).toBe(e.from.status);
    }
  });

  it("a cancelled or cascaded result never wakes the parent (§5.3)", () => {
    for (const e of children.edges) {
      if (e.from.delivery !== "disposed" || !e.step.ok) continue;
      expect(e.step.state.delivery).toBe("disposed");
      expect(types(e.step.effects)).not.toContain("planWake");
    }
  });

  it("I-C5: after a restart no wake is planned to run by itself", () => {
    for (const e of children.edges) {
      if (e.event.type !== "engineRecovered" || !e.step.ok) continue;
      for (const f of e.step.effects) if (f.type === "planWake") expect(f.held).toBe(true);
    }
  });

  it("every terminal task has a result recorded and no open request", () => {
    for (const e of children.edges) {
      if (!e.step.ok || isChildTerminal(e.from.status) || !isChildTerminal(e.step.state.status))
        continue;
      expect(types(e.step.effects)).toContain("recordResult");
      expect(e.step.state.openRequests).toBe(0);
    }
  });
});

// ── Wakes ──────────────────────────────────────────────────────────────────────────────────────

const WAKE_EVENTS: WakeEvent[] = [
  { type: "dispatch", route: "steer" },
  { type: "dispatch", route: "newTurn" },
  { type: "steerRejected" },
  { type: "accepted" },
  { type: "deliveryUnknown" },
  { type: "hold" },
  { type: "acknowledged", taskId: makeId("ChildTaskId", "a1") },
  { type: "parentArchived" },
  { type: "deliver", route: "newTurn" },
  { type: "dismiss" },
  { type: "engineRecovered" },
];
const wakeSeed: WakeState = {
  status: "planned",
  generation: 1,
  taskIds: [makeId("ChildTaskId", "a1")],
};
const wakes = explore([wakeSeed], () => WAKE_EVENTS, reduceWake);

describe("wake invariants over every reachable state", () => {
  it("F15 / I-C5: an uncertain or recovered wake is never replayed", () => {
    for (const e of wakes.edges) {
      if (!e.step.ok) continue;
      if (e.from.status === "deliveryUnknown" || e.event.type === "engineRecovered") {
        expect(types(e.step.effects)).not.toContain("deliverWake");
      }
    }
  });
});

// ── Run sessions ───────────────────────────────────────────────────────────────────────────────

const RUN_EVENTS: RunSessionEvent[] = [
  { type: "approval", approved: true },
  { type: "approval", approved: false },
  { type: "setupExited", code: 0 },
  { type: "setupExited", code: 1 },
  { type: "spawnFailed" },
  { type: "stop" },
  { type: "restart" },
  { type: "processExited", code: 0 },
  { type: "timer", name: "T_runStopGrace" },
  { type: "engineStopped" },
];
const runStart = {
  projectTrusted: true,
  runCommandSet: true,
  activeSessionOnCheckout: false,
  accessLevel: "ask",
  threadGrant: false,
} as const;
const runs = explore(
  [
    must(startRunSession({ ...runStart, by: "agent", hasSetup: true })).state,
    must(startRunSession({ ...runStart, by: "user", hasSetup: false })).state,
  ],
  () => RUN_EVENTS,
  reduceRunSession,
);

describe("Run session invariants over every reachable state", () => {
  it("terminal sessions are absorbing, and every live end releases the shared lease", () => {
    for (const e of runs.edges) {
      if (!e.step.ok) continue;
      if (runTerminal(e.from)) expect(e.step.state).toEqual(e.from);
      const live = ["preparing", "running", "stopping"].includes(e.from.status);
      if (live && runTerminal(e.step.state) && e.event.type !== "engineStopped") {
        expect(types(e.step.effects)).toContain("releaseSharedLease");
      }
    }
  });
});

// ── Check runs ─────────────────────────────────────────────────────────────────────────────────

const CHECK_EVENTS: CheckRunEvent[] = [
  { type: "leaseAcquired" },
  { type: "prepared", tree: "t1", inputsMatch: true },
  { type: "prepared", tree: "t1", inputsMatch: false },
  { type: "processExited", code: 0 },
  { type: "processExited", code: 1 },
  { type: "verified", treeAfter: "t2", mutatedFiles: ["x"] },
  { type: "timer", name: "T_checkTimeout" },
  { type: "cancel", reason: "user" },
  { type: "spawnFailed" },
  { type: "engineStopped" },
];
const checks = explore(
  [{ status: "queued" as const, leaseHeld: false }],
  () => CHECK_EVENTS,
  reduceCheckRun,
);

describe("check-run invariants over every reachable state", () => {
  it("I-L3: the lease is held while the check can write, and released when it ends", () => {
    for (const s of checks.states) {
      if (s.status === "running" || s.status === "verifying") expect(s.leaseHeld).toBe(true);
      if (!isCheckLive(s.status)) expect(s.leaseHeld).toBe(false);
    }
    for (const e of checks.edges) {
      if (!e.step.ok || !e.from.leaseHeld || e.step.state.leaseHeld) continue;
      if (e.event.type !== "engineStopped") expect(types(e.step.effects)).toContain("releaseLease");
    }
  });
});

// ── Engine ─────────────────────────────────────────────────────────────────────────────────────

const idle: WorkSnapshot = {
  clients: 0,
  queuedTurns: 0,
  liveTurns: 0,
  runningChecks: 0,
  runningRunSessions: 0,
  openTerminals: 0,
  openRequestsOnLiveTurns: 0,
};
const busy: WorkSnapshot = { ...idle, liveTurns: 1 };
const waiting: WorkSnapshot = { ...idle, clients: 1, openRequestsOnLiveTurns: 0, queuedTurns: 2 };
const ENGINE_EVENTS: EngineEvent[] = [
  { type: "lockBusy" },
  { type: "lockAcquired", schema: "older" },
  { type: "lockAcquired", schema: "newer" },
  { type: "migrated" },
  { type: "recovered" },
  ...[idle, busy, waiting].flatMap((work): EngineEvent[] => [
    { type: "activityChanged", work },
    { type: "timer", name: "T_idle", work },
    { type: "workSettled", work },
  ]),
  { type: "drain", mode: "wait" },
  { type: "drain", mode: "stop" },
  { type: "leaveRunning" },
  { type: "shutdownComplete" },
  { type: "crash" },
];
const engines = explore(
  [false, true].map((keep) => ({
    phase: "locking" as const,
    keepRunningInBackground: keep,
    background: false,
  })),
  () => ENGINE_EVENTS,
  reduceEngine,
);

describe("engine invariants over every reachable state", () => {
  it("I-E4: idle exit only when idle; drain stops only after running work settled", () => {
    for (const e of engines.edges) {
      if (!e.step.ok || e.step.state.phase !== "stopping" || e.from.phase === "stopping") continue;
      if (e.from.phase === "ready") {
        expect(e.event.type === "timer" && isIdle(e.event.work)).toBe(true);
        expect(e.from.keepRunningInBackground).toBe(false);
      } else {
        expect(e.event.type === "workSettled" && drained(e.event.work)).toBe(true);
      }
    }
  });

  it("I-E4: a wait-drain never stops running work", () => {
    for (const e of engines.edges) {
      if (e.event.type === "drain" && e.event.mode === "wait" && e.step.ok) {
        expect(types(e.step.effects)).not.toContain("stopAllTurns");
      }
    }
  });
});
