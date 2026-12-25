// The engine process's lifecycle (lifecycle.md §10.1): ready → draining → stopping → exit.
// - Idle exit (E6): no clients, nothing queued, running or waiting on a live decision, and no
//   committed change for T_idle → stop. "Keep running in background" turns it off.
// - Drain (E7–E9): the dispatch gate closes for good; wait lets running work end, stop interrupts
//   it (T14, S6, K8). Both are bounded: wait escalates to stop after its limit, and stop exits once
//   its own limit passes, whatever is left (Job Objects end the provider trees with the engine).
// Recovery (E4, §10.4) runs inside `createEngine`, before the port opens.
import { randomUUID } from "node:crypto";
import { engine as core } from "@mythra/core";
import {
  type AdminStatus,
  type EngineNotice,
  type Principal,
  Scope,
  type Settings,
} from "@mythra/protocol";

type ProcessState = AdminStatus["state"];
export type DrainMode = "wait" | "stop";

export interface LifecycleTimings {
  /** T_idle: how long the idle condition must hold before the engine exits. */
  idleMs: number;
  idleCheckMs: number;
  /** How often a drain re-reads what is still running. */
  drainPollMs: number;
  /** The hard limit of drain(wait); what still runs after it is stopped. */
  waitLimitMs: number;
  /** How long after the stops went out the engine exits anyway (T_stopGrace is 10 s). */
  stopLimitMs: number;
}

const DEFAULT_TIMINGS: LifecycleTimings = {
  idleMs: 10 * 60_000,
  idleCheckMs: 30_000,
  drainPollMs: 250,
  waitLimitMs: 60 * 60_000,
  stopLimitMs: 30_000,
};

export interface LifecycleOptions {
  engine: Pick<core.Engine, "hostId" | "store" | "drain" | "activity" | "dispatch" | "snapshot">;
  clients(): number;
  notice(n: EngineNotice): void;
  /** Runs the shutdown hooks (E10) and exits the process. */
  exit(reason: string): Promise<void>;
  log(message: string): void;
  timings?: Partial<LifecycleTimings>;
}

export interface Lifecycle {
  readonly state: ProcessState;
  status(): Promise<AdminStatus>;
  drain(mode: DrainMode): void;
  /** Something that should restart the idle clock happened (a ticket was issued). */
  touch(): void;
  /** Starts the idle monitor. */
  start(): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createLifecycle(o: LifecycleOptions): Lifecycle {
  const t: LifecycleTimings = { ...DEFAULT_TIMINGS, ...o.timings };
  const system: Principal = {
    id: `local:${o.engine.hostId}`,
    kind: "local",
    scopes: [...Scope.options],
  };
  let state: ProcessState = "ready";
  let mode: DrainMode = "wait";
  let stopsSentAt: number | null = null;
  let idleSince: number | null = null;
  let lastWatermark = "";
  let idleTimer: NodeJS.Timeout | null = null;
  let checking = false;

  const stopping = (reason: string) => {
    if (state === "stopping") return;
    state = "stopping";
    if (idleTimer) clearInterval(idleTimer);
    o.notice({ kind: "stopping", message: "The engine is stopping." });
    void o.exit(reason);
  };

  const command = async (method: string, args: object) => {
    const params = { cmd: { id: randomUUID() }, args };
    const r = await o.engine.dispatch(system, { method, params });
    if (!r.ok && r.error.data.code !== "CAPABILITY_UNSUPPORTED") {
      o.log(`drain: ${method} refused (${r.error.data.code})`);
    }
  };

  const stopAll = async () => {
    stopsSentAt = Date.now();
    const live = await core.readLiveWork(o.engine.store);
    o.log(
      `drain(stop): stopping ${live.turns.length} turns, ${live.runSessions.length} Run ` +
        `sessions, ${live.checkRuns.length} checks, ${live.reviewRuns.length} reviews`,
    );
    await Promise.all([
      ...live.turns.map((x) => command("turn.stop", x)),
      ...live.runSessions.map((runSessionId) => command("runSession.stop", { runSessionId })),
      ...live.checkRuns.map((checkRunId) => command("checks.cancel", { checkRunId })),
      ...live.reviewRuns.map((reviewRunId) => command("review.cancel", { reviewRunId })),
    ]);
  };

  const drainLoop = async () => {
    const started = Date.now();
    try {
      if (mode === "stop") await stopAll();
      for (;;) {
        const work = core.drainWork(await o.engine.activity());
        if (work === 0) break;
        const now = Date.now();
        if (stopsSentAt === null && now - started >= t.waitLimitMs) {
          o.log(`drain(wait): ${work} still running at the ${t.waitLimitMs} ms limit; stopping`);
          mode = "stop";
          await stopAll();
        } else if (stopsSentAt !== null && now - stopsSentAt >= t.stopLimitMs) {
          o.log(`drain(stop): ${work} still running ${t.stopLimitMs} ms after stop; exiting`);
          break;
        }
        await sleep(t.drainPollMs);
      }
    } catch (e) {
      o.log(`drain failed: ${(e as Error).message}`);
    }
    stopping(`drain(${mode})`);
  };

  const idleCheck = async () => {
    if (state !== "ready" || checking) return;
    checking = true;
    try {
      if (o.clients() > 0) {
        idleSince = null;
        return;
      }
      const { snapshot } = await o.engine.snapshot("settings");
      if ((snapshot as { settings: Settings }).settings.engine.keepRunningInBackground) {
        idleSince = null;
        return;
      }
      const activity = await o.engine.activity();
      const watermark = await o.engine.store.watermark();
      // Any committed change counts as activity, so a short turn between two checks resets too.
      const quiet = core.isIdle(activity) && watermark === lastWatermark && o.clients() === 0;
      lastWatermark = watermark;
      if (!quiet) {
        idleSince = null;
        return;
      }
      idleSince ??= Date.now();
      if (state === "ready" && Date.now() - idleSince >= t.idleMs) {
        o.log(`idle for ${Math.round((Date.now() - idleSince) / 1000)} s; exiting`);
        stopping("idle");
      }
    } catch (e) {
      o.log(`idle check failed: ${(e as Error).message}`);
    } finally {
      checking = false;
    }
  };

  return {
    get state() {
      return state;
    },
    async status() {
      const none = { state, activeWork: 0, openRequests: 0 };
      if (state === "stopping") return none;
      try {
        const activity = await o.engine.activity();
        return {
          state,
          activeWork: core.drainWork(activity),
          openRequests: activity.openRequests,
        };
      } catch {
        return none;
      }
    },
    drain(m) {
      if (state === "stopping") return;
      if (state === "draining") {
        if (m === "stop" && mode === "wait") {
          o.log("drain(wait) upgraded to drain(stop)");
          mode = "stop";
          void stopAll().catch((e) => o.log(`drain(stop) failed: ${(e as Error).message}`));
        }
        return;
      }
      state = "draining";
      mode = m;
      if (idleTimer) clearInterval(idleTimer);
      o.engine.drain();
      o.log(`drain(${m}) started`);
      o.notice({
        kind: "draining",
        message:
          m === "wait"
            ? "No new work starts; running work finishes, then the engine stops."
            : "Running work is being stopped, then the engine stops.",
      });
      void drainLoop();
    },
    touch() {
      idleSince = null;
      lastWatermark = "";
    },
    start() {
      if (idleTimer || state !== "ready") return;
      idleTimer = setInterval(() => void idleCheck(), t.idleCheckMs);
      idleTimer.unref();
    },
  };
}
