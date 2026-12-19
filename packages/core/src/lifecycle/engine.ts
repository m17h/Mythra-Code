// The engine process (lifecycle.md §10.1) and the shell's attach-or-start decision (§10.2).
// Crash recovery (§10.4) is the `engineRecovered` event of each machine.
import { armTimer, type CommonEffect, ok, reject, type Step } from "./types.ts";

export type EnginePhase =
  "locking" | "migrating" | "recovering" | "ready" | "draining" | "stopping" | "exited" | "dead";

export type EngineExit = 0 | "LOCKED" | "SCHEMA_NEWER";

export interface EngineState {
  readonly phase: EnginePhase;
  readonly keepRunningInBackground: boolean;
  /** Tray "Leave it running": stay up until idle. */
  readonly background: boolean;
  readonly drainMode?: "wait" | "stop";
  readonly exit?: EngineExit;
}

/** What keeps the engine alive (§10.1 "Idle condition"). Persisted-only decisions don't count. */
export interface WorkSnapshot {
  readonly clients: number;
  /** Turns in queued/starting/running/stopping. */
  readonly queuedTurns: number;
  readonly liveTurns: number;
  readonly runningChecks: number;
  readonly runningRunSessions: number;
  readonly openTerminals: number;
  readonly openRequestsOnLiveTurns: number;
}

export function isIdle(w: WorkSnapshot): boolean {
  return (
    w.clients === 0 &&
    w.queuedTurns + w.liveTurns === 0 &&
    w.runningChecks === 0 &&
    w.runningRunSessions === 0 &&
    w.openTerminals === 0 &&
    w.openRequestsOnLiveTurns === 0
  );
}

/** E9: running work has settled (`liveTurns` = starting/running/stopping). */
export function drained(w: WorkSnapshot): boolean {
  return w.liveTurns === 0 && w.runningChecks === 0 && w.runningRunSessions === 0;
}

export type EngineEvent =
  | { readonly type: "lockBusy" }
  | { readonly type: "lockAcquired"; readonly schema: "older" | "current" | "newer" }
  | { readonly type: "migrated" }
  | { readonly type: "recovered" }
  | { readonly type: "activityChanged"; readonly work: WorkSnapshot }
  | { readonly type: "timer"; readonly name: "T_idle"; readonly work: WorkSnapshot }
  /** `/admin/drain`, `engine.drain`, a newer shell, or the tray. */
  | { readonly type: "drain"; readonly mode: "wait" | "stop" }
  | { readonly type: "leaveRunning" }
  | { readonly type: "workSettled"; readonly work: WorkSnapshot }
  | { readonly type: "shutdownComplete" }
  | { readonly type: "crash" };

export type EngineEffect =
  | CommonEffect
  | { readonly type: "backupDatabase" }
  | { readonly type: "runMigrations" }
  | { readonly type: "runRecovery" }
  | { readonly type: "bindLoopback" }
  | { readonly type: "writeEngineJson" }
  | { readonly type: "closeDispatchGate" }
  | { readonly type: "noticeDraining" }
  | { readonly type: "stopAllTurns" }
  | { readonly type: "stopRunSessions" }
  | { readonly type: "cancelChecks" }
  | { readonly type: "markCleanShutdown" }
  | { readonly type: "closeClients"; readonly wsCode: 4009 }
  | { readonly type: "flush" }
  | { readonly type: "removeEngineJson" }
  | { readonly type: "releaseLock" };

type EngineStep = Step<EngineState, EngineEffect>;
const M = "engine";

export function startEngine(keepRunningInBackground: boolean): EngineStep {
  return ok({ phase: "locking", keepRunningInBackground, background: false }); // E1
}

const SHUTDOWN: readonly EngineEffect[] = [
  { type: "closeClients", wsCode: 4009 },
  { type: "flush" },
  { type: "removeEngineJson" },
  { type: "releaseLock" },
];

export function reduceEngine(s: EngineState, e: EngineEvent): EngineStep {
  const bad = (code?: "guardFailed"): EngineStep => reject(M, s.phase, e.type, code);
  if (e.type === "crash") {
    return s.phase === "exited" || s.phase === "dead" ? bad() : ok({ ...s, phase: "dead" }); // E11
  }
  switch (e.type) {
    case "lockBusy": // E2
      return s.phase === "locking" ? ok({ ...s, phase: "exited", exit: "LOCKED" }) : bad();
    case "lockAcquired": // E3 / I-E8
      if (s.phase !== "locking") return bad();
      if (e.schema === "newer") {
        return ok({ ...s, phase: "exited", exit: "SCHEMA_NEWER" }, [{ type: "releaseLock" }]);
      }
      return ok({ ...s, phase: "migrating" }, [
        ...(e.schema === "older" ? [{ type: "backupDatabase" } as const] : []),
        { type: "runMigrations" },
      ]);
    case "migrated": // E4
      return s.phase === "migrating"
        ? ok({ ...s, phase: "recovering" }, [{ type: "runRecovery" }])
        : bad();
    case "recovered": // E5
      if (s.phase !== "recovering") return bad();
      return ok({ ...s, phase: "ready" }, [{ type: "bindLoopback" }, { type: "writeEngineJson" }]);

    case "activityChanged":
      if (s.phase !== "ready") return ok(s);
      return ok(s, isIdle(e.work) ? [armTimer("T_idle")] : []);
    case "timer": // E6: the guard is rechecked when the timer fires (I-E4).
      if (s.phase !== "ready" || s.keepRunningInBackground || !isIdle(e.work)) return ok(s);
      return ok({ ...s, phase: "stopping" }, [{ type: "markCleanShutdown" }, ...SHUTDOWN]);

    case "drain": {
      if (s.phase !== "ready" && s.phase !== "draining") return bad();
      const stop: EngineEffect[] =
        e.mode === "stop"
          ? [{ type: "stopAllTurns" }, { type: "stopRunSessions" }, { type: "cancelChecks" }]
          : [];
      if (s.phase === "draining") {
        // A wait-drain can be upgraded to Stop; never the other way.
        return s.drainMode === "stop" || e.mode === "wait"
          ? ok(s)
          : ok({ ...s, drainMode: "stop" }, stop);
      }
      return ok({ ...s, phase: "draining", drainMode: e.mode }, [
        { type: "closeDispatchGate" },
        { type: "noticeDraining" },
        ...stop,
      ]); // E7 / E8
    }
    case "leaveRunning":
      return s.phase === "ready" ? ok({ ...s, background: true }) : bad();
    case "workSettled": // E9
      if (s.phase !== "draining") return ok(s);
      if (!drained(e.work)) return ok(s);
      return ok({ ...s, phase: "stopping" }, [{ type: "markCleanShutdown" }, ...SHUTDOWN]);
    case "shutdownComplete": // E10
      return s.phase === "stopping" ? ok({ ...s, phase: "exited", exit: 0 }) : bad();
  }
}

// ── §10.2 Shell bootstrap ──────────────────────────────────────────────────────────────────────

export type BootstrapObservation =
  | {
      readonly kind: "health";
      readonly version: "same" | "older" | "newer";
      readonly ready: boolean;
    }
  /** No health response, or no `engine.json` (B5). */
  | { readonly kind: "noEngine" }
  | { readonly kind: "spawnedExitedLocked" }
  /** The lock is held but `/health` never answered within 10 s (B7). */
  | { readonly kind: "lockHeldNoHealth" };

export type BootstrapAction =
  | { readonly action: "attach" }
  | { readonly action: "drainThenReplace"; readonly waitFor: "verifiedPidExit" }
  | { readonly action: "connectIfNegotiated"; readonly notice: "windowOlderThanEngine" }
  | { readonly action: "spawnDetached"; readonly pollHealthMs: 10_000 }
  | { readonly action: "probe" }
  | { readonly action: "showNotResponding"; readonly restart: "verifiedPidOnly" };

export function bootstrapStep(o: BootstrapObservation): BootstrapAction {
  switch (o.kind) {
    case "health":
      if (o.version === "older") return { action: "drainThenReplace", waitFor: "verifiedPidExit" }; // B3
      if (o.version === "newer")
        return { action: "connectIfNegotiated", notice: "windowOlderThanEngine" }; // B4
      return o.ready ? { action: "attach" } : { action: "probe" }; // B2
    case "noEngine":
      return { action: "spawnDetached", pollHealthMs: 10_000 }; // B5
    case "spawnedExitedLocked":
      return { action: "probe" }; // B6: another start won; back to B1
    case "lockHeldNoHealth":
      return { action: "showNotResponding", restart: "verifiedPidOnly" }; // B7
  }
}
