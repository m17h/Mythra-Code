import { describe, expect, it } from "vitest";
import { type ActivityInput, deriveActivity } from "./activity.ts";
import {
  type BootstrapObservation,
  bootstrapStep,
  type EngineEvent,
  type EngineState,
  reduceEngine,
  startEngine,
  type WorkSnapshot,
} from "./engine.ts";
import { must, types } from "./test-support.ts";

const idle: WorkSnapshot = {
  clients: 0,
  queuedTurns: 0,
  liveTurns: 0,
  runningChecks: 0,
  runningRunSessions: 0,
  openTerminals: 0,
  openRequestsOnLiveTurns: 0,
};
const eng = (phase: EngineState["phase"], o: Partial<EngineState> = {}): EngineState => ({
  phase,
  keepRunningInBackground: false,
  background: false,
  ...o,
});
const SHUTDOWN = ["markCleanShutdown", "closeClients", "flush", "removeEngineJson", "releaseLock"];

describe("engine process (lifecycle.md §10.1)", () => {
  it("E1 starts by locking", () => {
    expect(must(startEngine(false)).state.phase).toBe("locking");
  });

  it.each<[string, EngineState, EngineEvent, Partial<EngineState>, string[]]>([
    ["E2", eng("locking"), { type: "lockBusy" }, { phase: "exited", exit: "LOCKED" }, []],
    [
      "E3 older schema backs up first",
      eng("locking"),
      { type: "lockAcquired", schema: "older" },
      { phase: "migrating" },
      ["backupDatabase", "runMigrations"],
    ],
    [
      "E3 current schema",
      eng("locking"),
      { type: "lockAcquired", schema: "current" },
      { phase: "migrating" },
      ["runMigrations"],
    ],
    [
      "E3 newer schema refused (I-E8)",
      eng("locking"),
      { type: "lockAcquired", schema: "newer" },
      { phase: "exited", exit: "SCHEMA_NEWER" },
      ["releaseLock"],
    ],
    ["E4", eng("migrating"), { type: "migrated" }, { phase: "recovering" }, ["runRecovery"]],
    [
      "E5",
      eng("recovering"),
      { type: "recovered" },
      { phase: "ready" },
      ["bindLoopback", "writeEngineJson"],
    ],
    [
      "idle arms T_idle",
      eng("ready"),
      { type: "activityChanged", work: idle },
      { phase: "ready" },
      ["armTimer"],
    ],
    [
      "E6",
      eng("ready"),
      { type: "timer", name: "T_idle", work: idle },
      { phase: "stopping" },
      SHUTDOWN,
    ],
    [
      "E6 keep running in background",
      eng("ready", { keepRunningInBackground: true }),
      { type: "timer", name: "T_idle", work: idle },
      { phase: "ready" },
      [],
    ],
    [
      "E6 a client connected meanwhile",
      eng("ready"),
      { type: "timer", name: "T_idle", work: { ...idle, clients: 1 } },
      { phase: "ready" },
      [],
    ],
    [
      "E7",
      eng("ready"),
      { type: "drain", mode: "wait" },
      { phase: "draining", drainMode: "wait" },
      ["closeDispatchGate", "noticeDraining"],
    ],
    [
      "E8",
      eng("ready"),
      { type: "drain", mode: "stop" },
      { phase: "draining", drainMode: "stop" },
      ["closeDispatchGate", "noticeDraining", "stopAllTurns", "stopRunSessions", "cancelChecks"],
    ],
    [
      "wait upgraded to stop",
      eng("draining", { drainMode: "wait" }),
      { type: "drain", mode: "stop" },
      { drainMode: "stop" },
      ["stopAllTurns", "stopRunSessions", "cancelChecks"],
    ],
    [
      "E9",
      eng("draining", { drainMode: "wait" }),
      { type: "workSettled", work: { ...idle, clients: 2, queuedTurns: 3 } },
      { phase: "stopping" },
      SHUTDOWN,
    ],
    [
      "E9 work still running",
      eng("draining"),
      { type: "workSettled", work: { ...idle, liveTurns: 1 } },
      { phase: "draining" },
      [],
    ],
    ["E10", eng("stopping"), { type: "shutdownComplete" }, { phase: "exited", exit: 0 }, []],
    ["E11", eng("ready"), { type: "crash" }, { phase: "dead" }, []],
    ["Leave it running", eng("ready"), { type: "leaveRunning" }, { background: true }, []],
  ])("%s", (_, from, event, to, effects) => {
    const step = must(reduceEngine(from, event));
    expect(step.state).toMatchObject(to);
    expect(types(step.effects)).toEqual(effects);
  });

  it.each<[string, Partial<WorkSnapshot>]>([
    ["a client", { clients: 1 }],
    ["a queued turn", { queuedTurns: 1 }],
    ["a running check", { runningChecks: 1 }],
    ["a Run session (I-S5)", { runningRunSessions: 1 }],
    ["an open terminal", { openTerminals: 1 }],
    ["an open request on a live turn", { openRequestsOnLiveTurns: 1 }],
  ])("never idle-exits with %s (I-E4)", (_, o) => {
    const step = must(
      reduceEngine(eng("ready"), { type: "timer", name: "T_idle", work: { ...idle, ...o } }),
    );
    expect(step.state.phase).toBe("ready");
  });

  it("rejects out-of-order phases", () => {
    expect(reduceEngine(eng("ready"), { type: "migrated" }).ok).toBe(false);
    expect(reduceEngine(eng("exited"), { type: "crash" }).ok).toBe(false);
  });
});

describe("shell bootstrap (lifecycle.md §10.2)", () => {
  it.each<[string, BootstrapObservation, string]>([
    ["B2", { kind: "health", version: "same", ready: true }, "attach"],
    ["B3", { kind: "health", version: "older", ready: true }, "drainThenReplace"],
    ["B4", { kind: "health", version: "newer", ready: true }, "connectIfNegotiated"],
    ["B5", { kind: "noEngine" }, "spawnDetached"],
    ["B6", { kind: "spawnedExitedLocked" }, "probe"],
    ["B7", { kind: "lockHeldNoHealth" }, "showNotResponding"],
  ])("%s", (_, o, action) => {
    expect(bootstrapStep(o).action).toBe(action);
  });
});

describe("thread activity (lifecycle.md §11)", () => {
  const none: ActivityInput = {
    activeTurn: null,
    openRequest: false,
    childAwaitingLaunchApproval: false,
    threadHold: false,
    headQueueEntryHeld: false,
    liveCheckRun: false,
    activeChildren: false,
  };
  it.each<[Partial<ActivityInput>, string]>([
    [{ activeTurn: "unresolved", openRequest: true }, "unresolved"],
    [{ activeTurn: "running", openRequest: true }, "waitingOnYou"],
    [{ childAwaitingLaunchApproval: true, threadHold: true }, "waitingOnYou"],
    [{ activeTurn: "running", threadHold: true }, "held"],
    [{ headQueueEntryHeld: true }, "held"],
    [{ activeTurn: "stopping" }, "stopping"],
    [{ activeTurn: "running", liveCheckRun: true }, "running"],
    [{ activeTurn: "starting" }, "starting"],
    [{ activeTurn: "queued" }, "queued"],
    [{ liveCheckRun: true, activeChildren: true }, "checking"],
    [{ activeChildren: true }, "waitingChildren"],
    [{}, "idle"],
  ])("%o → %s", (o, want) => {
    expect(deriveActivity({ ...none, ...o })).toBe(want);
  });
});
