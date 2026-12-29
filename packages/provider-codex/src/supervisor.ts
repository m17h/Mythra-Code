// Keeps app-server processes: one per compatible profile, shared by its sessions, restarted after
// a crash under a strict policy, and never used to replay a write.
import { LimitsEmitter, ProviderError } from "@mythra/provider-kit";
import { limitsReport } from "./account.ts";
import { RetryableReadError } from "./connection.ts";
import { CodexRuntime, type RuntimeProfile } from "./runtime.ts";
import type { JsonObject } from "./wire.ts";

export interface SupervisorOptions {
  /** How long an unused runtime stays up for the next read or session. Default 10 s. */
  idleMs?: number;
  /** Wait after a crash before starting a replacement. Default 1.5 s. */
  restartGraceMs?: number;
  /** A replacement that dies within this window pauses the profile for as long. Default 60 s. */
  crashWindowMs?: number;
  closeGraceMs?: number;
  /** For tests: how runtimes are made. */
  create?: (profile: RuntimeProfile) => CodexRuntime;
}

export interface Lease {
  readonly runtime: CodexRuntime;
  release(): void;
}

interface Entry {
  runtime: CodexRuntime | null;
  starting: Promise<CodexRuntime> | null;
  refs: number;
  idle: NodeJS.Timeout | undefined;
  /** When the last unexpected exit happened, and whether the dead one was itself a restart. */
  crashedAt: number | null;
  restart: boolean;
  /** Until when nothing is started, after a replacement died too. */
  pausedUntil: number;
  /** The CODEX_HOME its process runs from. */
  home: string | undefined;
}

export type SupervisorStatus = "idle" | "running" | "paused";

export class CodexSupervisor {
  readonly #o: {
    idleMs: number;
    restartGraceMs: number;
    crashWindowMs: number;
    closeGraceMs: number;
    create: ((profile: RuntimeProfile) => CodexRuntime) | undefined;
  };
  readonly #entries = new Map<string, Entry>();
  /** Runtimes made for one session only (a thread loaded elsewhere with other bindings). */
  readonly #dedicated = new Set<CodexRuntime>();
  /** Set aside by `retireHome`: they finish what they're doing, and then stop. */
  readonly #retired = new Set<Entry>();
  /** Shutdowns in progress, so dispose() waits for every process to be gone. */
  readonly #stopping = new Set<Promise<void>>();
  /** Rate-limit pushes from every runtime: the account's quota is one, whichever process saw it. */
  readonly limits = new LimitsEmitter();

  constructor(o: SupervisorOptions = {}) {
    this.#o = {
      idleMs: o.idleMs ?? 10_000,
      restartGraceMs: o.restartGraceMs ?? 1_500,
      crashWindowMs: o.crashWindowMs ?? 60_000,
      closeGraceMs: o.closeGraceMs ?? 2_000,
      create: o.create,
    };
  }

  status(key: string): SupervisorStatus {
    const e = this.#entries.get(key);
    if (e && e.pausedUntil > Date.now()) return "paused";
    return e?.runtime?.alive ? "running" : "idle";
  }

  /** The shared runtime for a profile (started if needed), or a dedicated one with `fresh`. */
  async acquire(profile: RuntimeProfile, options: { fresh?: boolean } = {}): Promise<Lease> {
    if (options.fresh) {
      const rt = await this.#spawn(profile);
      this.#dedicated.add(rt);
      let released = false;
      return {
        runtime: rt,
        release: () => {
          if (released) return;
          released = true;
          this.#dedicated.delete(rt);
          this.#stop(rt);
        },
      };
    }
    const e = this.#entry(profile);
    e.refs++;
    clearTimeout(e.idle);
    try {
      const rt = await this.#shared(profile, e);
      let released = false;
      return {
        runtime: rt,
        release: () => {
          if (released) return;
          released = true;
          this.#release(e, rt);
        },
      };
    } catch (err) {
      e.refs--;
      if (e.refs === 0 && this.#retired.has(e)) this.#retire(e);
      throw err;
    }
  }

  /** The shared runtimes of a profile that currently exist (for loaded-thread checks). */
  runtimes(key: string): CodexRuntime[] {
    const rt = this.#entries.get(key)?.runtime;
    return rt?.alive ? [rt] : [];
  }

  /**
   * A safe read. If its process dies before replying, it's sent once more on the replacement;
   * nothing else is ever resent. quirk: CODEX-001
   */
  async read<T>(profile: RuntimeProfile, method: string, params: JsonObject): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const lease = await this.acquire(profile);
      try {
        return await lease.runtime.request<T>(method, params);
      } catch (err) {
        if (!(err instanceof RetryableReadError) || attempt > 0) throw err;
      } finally {
        lease.release();
      }
    }
  }

  /**
   * Restarts an idle profile so Codex reloads its catalog. Refused while anything uses it; the
   * reservation is checked again after stopping, since a read can slip in. quirk: CODEX-043
   */
  async restartWhenIdle(key: string): Promise<"restarted" | "busy"> {
    const e = this.#entries.get(key);
    if (!e?.runtime) return "restarted";
    if (e.refs > 0 || e.starting) return "busy";
    const rt = e.runtime;
    e.runtime = null;
    clearTimeout(e.idle);
    await rt.shutdown(this.#o.closeGraceMs);
    return e.refs > 0 ? "busy" : "restarted";
  }

  /**
   * Stops now the idle processes that run from `home`, an account being removed (M3.38), so its
   * folder can go. One still in use is left to finish.
   */
  async stopIdleHome(home: string): Promise<void> {
    const keys = [...this.#entries].flatMap(([key, e]) =>
      e.runtime?.profile.home === home ? [key] : [],
    );
    await Promise.all(keys.map((key) => this.restartWhenIdle(key)));
  }

  /**
   * The sign-in in `home` changed: a running process keeps the one it read when it started, so
   * nothing new uses it. Idle ones stop now; a busy one finishes its work first.
   * quirk: CODEX-084
   */
  retireHome(home: string): void {
    for (const [key, e] of [...this.#entries]) {
      if (e.home !== home) continue;
      this.#entries.delete(key);
      clearTimeout(e.idle);
      this.#retired.add(e);
      if (e.refs === 0) this.#retire(e);
    }
  }

  #retire(e: Entry): void {
    this.#retired.delete(e);
    const rt = e.runtime;
    e.runtime = null;
    if (rt) this.#stop(rt);
  }

  /** Stops every idle process now, so an update can replace the program's files. quirk: CODEX-046 */
  async stopIdle(): Promise<void> {
    await Promise.all([...this.#entries.keys()].map((key) => this.restartWhenIdle(key)));
    await Promise.all([...this.#stopping]);
  }

  async dispose(): Promise<void> {
    const all = [...this.#dedicated];
    for (const e of [...this.#entries.values(), ...this.#retired]) {
      clearTimeout(e.idle);
      if (e.runtime) all.push(e.runtime);
      e.runtime = null;
    }
    this.#dedicated.clear();
    this.#retired.clear();
    for (const rt of all) this.#stop(rt);
    await Promise.all([...this.#stopping]);
  }

  #stop(rt: CodexRuntime): void {
    const p = rt.shutdown(this.#o.closeGraceMs).finally(() => this.#stopping.delete(p));
    this.#stopping.add(p);
  }

  #entry(profile: RuntimeProfile): Entry {
    let e = this.#entries.get(profile.key);
    if (!e) {
      e = {
        runtime: null,
        starting: null,
        refs: 0,
        idle: undefined,
        crashedAt: null,
        restart: false,
        pausedUntil: 0,
        home: profile.home,
      };
      this.#entries.set(profile.key, e);
    }
    return e;
  }

  async #shared(profile: RuntimeProfile, e: Entry): Promise<CodexRuntime> {
    if (e.runtime?.alive) return e.runtime;
    if (e.starting) return e.starting;
    if (e.pausedUntil > Date.now()) {
      throw new ProviderError(
        "closed",
        "Codex exited again within a minute of a restart. Try again in a minute.",
      );
    }
    e.starting = (async () => {
      const isRestart = e.crashedAt !== null;
      if (e.crashedAt !== null) {
        // The old process is confirmed gone (its exit fired); give its tree a moment.
        const wait = e.crashedAt + this.#o.restartGraceMs - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
      const rt = await this.#spawn(profile);
      e.restart = isRestart;
      e.crashedAt = null;
      rt.onExit(() => this.#onExit(e, rt));
      e.runtime = rt;
      return rt;
    })();
    try {
      return await e.starting;
    } finally {
      e.starting = null;
    }
  }

  async #spawn(profile: RuntimeProfile): Promise<CodexRuntime> {
    const rt = this.#o.create ? this.#o.create(profile) : new CodexRuntime(profile);
    rt.onRateLimits = (r) => {
      const report = limitsReport(r, "update");
      if (report) this.limits.emit(profile.home ? { ...report, home: profile.home } : report);
    };
    try {
      await rt.start();
      return rt;
    } catch (err) {
      void rt.shutdown(this.#o.closeGraceMs);
      throw err instanceof ProviderError
        ? err
        : new ProviderError("startTimeout", `Codex didn't start: ${String(err)}`);
    }
  }

  /**
   * After a crash, restart once after a short grace; a replacement that dies again within a
   * minute pauses the profile for a minute instead of looping. Nothing is replayed.
   * quirk: CODEX-042
   */
  #onExit(e: Entry, rt: CodexRuntime): void {
    if (e.runtime === rt) e.runtime = null;
    if (rt.stopping) return;
    const now = Date.now();
    if (e.restart && now - rt.startedAt < this.#o.crashWindowMs) {
      e.pausedUntil = now + this.#o.crashWindowMs;
      e.crashedAt = null;
      e.restart = false;
      return;
    }
    e.crashedAt = now;
    e.restart = false;
  }

  #release(e: Entry, rt: CodexRuntime): void {
    e.refs = Math.max(0, e.refs - 1);
    if (e.refs === 0 && this.#retired.has(e)) {
      this.#retire(e);
      return;
    }
    if (e.refs > 0 || e.runtime !== rt) return;
    clearTimeout(e.idle);
    const stop = () => {
      if (e.refs > 0 || e.runtime !== rt) return;
      e.runtime = null;
      this.#stop(rt);
    };
    if (this.#o.idleMs <= 0) stop();
    else {
      e.idle = setTimeout(stop, this.#o.idleMs);
      e.idle.unref();
    }
  }
}
