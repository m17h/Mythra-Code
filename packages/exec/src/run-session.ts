// Run sessions (lifecycle.md §7, S1-S12): a project's "Before each run" and Run commands in a
// checkout, at most one active per checkout. The engine maps these onto `RunSession` rows.
import { randomUUID } from "node:crypto";
import path from "node:path";
import { TextDecoder } from "node:util";
import type { DetectedLink, RunSession } from "@mythra/protocol";
import { LinkDetector, type LinkSpan } from "./links.ts";
import { OutputBuffer } from "./output.ts";
import type { Env, ExitInfo, SpawnedProcess, Spawner } from "./spawner.ts";

export type RunStatus = Exclude<RunSession["status"], "awaitingApproval" | "lost">;

export interface RunState {
  id: string;
  /** Resolved checkout identity (I-S1: one active session per identity). */
  checkoutKey: string;
  cwd: string;
  command: string;
  beforeEachRun: string | null;
  status: RunStatus;
  failedPhase?: "setup" | "spawn";
  exitCode?: number;
  /** The error when a command couldn't start. */
  error?: string;
  pid?: number;
  /** Most recent detected links, newest last. */
  links: DetectedLink[];
  outputPath: string;
  startedAt: number;
  endedAt?: number;
}

export type RunEvent =
  | { type: "status"; session: RunState }
  | { type: "output"; sessionId: string; offset: number; data: string }
  | { type: "links"; sessionId: string; links: LinkSpan[] };

export interface StartRunOptions {
  checkoutKey: string;
  /** Working directory, inside the checkout. */
  cwd: string;
  command: string;
  beforeEachRun?: string | null;
  env?: Env;
}

export interface RunSessionManagerOptions {
  spawner: Spawner;
  /** Folder for the full-output spill files, one per session. */
  outputDir: string;
  /** In-memory tail per session. Default 256 KiB (the `output` topic's tail). */
  ringBytes?: number;
  /** `T_runStopGrace`: interrupt, then kill the tree. Default 5 s. */
  stopGraceMs?: number;
  /** Base environment, default `process.env` (Run keeps the user's environment). */
  env?: Env;
  homeDir?: string;
  now?: () => number;
}

const MAX_LINKS = 50;
const ACTIVE: readonly RunStatus[] = ["preparing", "running", "stopping"];

interface Live {
  state: RunState;
  output: OutputBuffer;
  links: LinkDetector;
  decoder: TextDecoder;
  proc: SpawnedProcess | null;
  stopRequested: boolean;
  done: Promise<void>;
}

export class RunSessionManager {
  readonly #o: Required<Omit<RunSessionManagerOptions, "homeDir" | "env">> &
    Pick<RunSessionManagerOptions, "homeDir" | "env">;
  readonly #sessions = new Map<string, Live>();
  readonly #listeners = new Set<(e: RunEvent) => void>();
  #disposed = false;

  constructor(options: RunSessionManagerOptions) {
    this.#o = {
      ringBytes: 256 * 1024,
      stopGraceMs: 5_000,
      now: Date.now,
      ...options,
    };
  }

  on(listener: (e: RunEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get(id: string): RunState | undefined {
    const live = this.#sessions.get(id);
    return live ? { ...live.state, links: [...live.state.links] } : undefined;
  }

  /** The non-terminal session on a checkout, if any. */
  active(checkoutKey: string): RunState | undefined {
    for (const live of this.#sessions.values()) {
      if (live.state.checkoutKey === checkoutKey && ACTIVE.includes(live.state.status)) {
        return this.get(live.state.id);
      }
    }
    return undefined;
  }

  list(): RunState[] {
    return [...this.#sessions.keys()].map((id) => this.get(id) as RunState);
  }

  /** The retained output tail of a session. */
  output(id: string, maxBytes?: number): { text: string; size: number; retainedFrom: number } {
    const live = this.#require(id);
    return {
      text: live.output.text(maxBytes),
      size: live.output.size,
      retainedFrom: live.output.retainedFrom,
    };
  }

  /**
   * Start a session. If the checkout already has an active one it is stopped first: starting again
   * restarts (S12). Resolves once the new session exists; follow it through events or `get`.
   */
  async start(o: StartRunOptions): Promise<RunState> {
    // quirk: PLATFORM-020
    if (this.#disposed) throw new Error("Run sessions are shutting down; nothing new starts");
    const previous = this.active(o.checkoutKey);
    if (previous) await this.stop(previous.id);
    if (this.#disposed) throw new Error("Run sessions are shutting down; nothing new starts");
    if (this.active(o.checkoutKey)) throw new Error("Another Run session started on this checkout");

    const id = randomUUID();
    const state: RunState = {
      id,
      checkoutKey: o.checkoutKey,
      cwd: o.cwd,
      command: o.command,
      beforeEachRun: o.beforeEachRun?.trim() ? o.beforeEachRun : null,
      status: "preparing",
      links: [],
      outputPath: path.join(this.#o.outputDir, `run-${id}.log`),
      startedAt: this.#o.now(),
    };
    const live: Live = {
      state,
      output: new OutputBuffer({ capacityBytes: this.#o.ringBytes, spillPath: state.outputPath }),
      links: new LinkDetector({
        cwd: o.cwd,
        ...(this.#o.homeDir ? { homeDir: this.#o.homeDir } : {}),
      }),
      decoder: new TextDecoder("utf-8"),
      proc: null,
      stopRequested: false,
      done: Promise.resolve(),
    };
    this.#sessions.set(id, live);
    live.done = this.#drive(live, o.env ?? this.#o.env ?? process.env);
    return this.get(id) as RunState;
  }

  /** Restart a session with the same commands (S12); returns the new session. */
  async restart(id: string): Promise<RunState> {
    const s = this.#require(id).state;
    return this.start({
      checkoutKey: s.checkoutKey,
      cwd: s.cwd,
      command: s.command,
      beforeEachRun: s.beforeEachRun,
    });
  }

  /** Stop a session (S6-S8) and wait until it has ended. */
  async stop(id: string): Promise<RunState> {
    const live = this.#require(id);
    if (ACTIVE.includes(live.state.status) && !live.stopRequested) {
      live.stopRequested = true;
      this.#set(live, { status: "stopping" });
      const proc = live.proc;
      if (proc) {
        const graceful = proc.interrupt();
        const ended = proc.exited.then(() => true);
        const inTime = graceful
          ? await Promise.race([ended, delay(this.#o.stopGraceMs).then(() => false)])
          : false;
        if (!inTime) await proc.killTree();
      }
    }
    await live.done;
    return this.get(id) as RunState;
  }

  /** Wait for a session to reach a terminal state. */
  async wait(id: string): Promise<RunState> {
    await this.#require(id).done;
    return this.get(id) as RunState;
  }

  /** Stop every session and refuse new ones (engine shutdown). */
  async dispose(): Promise<void> {
    this.#disposed = true;
    await Promise.all(this.list().map((s) => this.stop(s.id)));
  }

  #require(id: string): Live {
    const live = this.#sessions.get(id);
    if (!live) throw new Error(`No Run session ${id}`);
    return live;
  }

  #emit(e: RunEvent): void {
    for (const l of this.#listeners) {
      try {
        l(e);
      } catch {
        // A listener's failure never stops the session.
      }
    }
  }

  #set(live: Live, patch: Partial<RunState>): void {
    Object.assign(live.state, patch);
    this.#emit({ type: "status", session: this.get(live.state.id) as RunState });
  }

  #write(live: Live, data: string): void {
    if (!data) return;
    const offset = live.output.append(data);
    this.#emit({ type: "output", sessionId: live.state.id, offset, data });
    this.#addLinks(live, live.links.push(data));
  }

  #addLinks(live: Live, spans: LinkSpan[]): void {
    if (spans.length === 0) return;
    const links = [...live.state.links, ...spans.map(({ length: _l, ...link }) => link)];
    live.state.links = links.slice(-MAX_LINKS);
    this.#emit({ type: "links", sessionId: live.state.id, links: spans });
  }

  async #phase(live: Live, line: string, env: Env): Promise<ExitInfo> {
    const proc = this.#o.spawner.spawn({
      command: { kind: "shell", line },
      cwd: live.state.cwd,
      env,
    });
    live.proc = proc;
    if (proc.pid !== undefined) this.#set(live, { pid: proc.pid });
    const onData = (chunk: Buffer) =>
      this.#write(live, live.decoder.decode(chunk, { stream: true }));
    proc.onStdout(onData);
    proc.onStderr(onData);
    // A stop that raced the spawn still reaches this process.
    if (live.stopRequested) await proc.killTree();
    const info = await proc.exited;
    live.proc = null;
    return info;
  }

  async #drive(live: Live, env: Env): Promise<void> {
    const s = live.state;
    let final: Partial<RunState>;
    try {
      if (s.beforeEachRun) {
        const setup = await this.#phase(live, s.beforeEachRun, env);
        if (setup.kind === "error") {
          final = { status: "failed", failedPhase: "setup", error: setup.message };
        } else if (live.stopRequested) {
          final = { status: "exited", ...exitCode(setup) };
        } else if (setup.code !== 0) {
          // S5: a failed setup means the Run command never starts.
          final = { status: "failed", failedPhase: "setup", ...exitCode(setup) };
        } else {
          final = {};
        }
        if (final.status) return void this.#finish(live, final);
      }
      if (live.stopRequested) return void this.#finish(live, { status: "exited" });
      this.#set(live, { status: "running" });
      const run = await this.#phase(live, s.command, env);
      final =
        run.kind === "error"
          ? { status: "failed", failedPhase: "spawn", error: run.message }
          : { status: "exited", ...exitCode(run) };
      this.#finish(live, final);
    } catch (e) {
      this.#finish(live, { status: "failed", failedPhase: "spawn", error: String(e) });
    } finally {
      await live.output.end();
    }
  }

  #finish(live: Live, patch: Partial<RunState>): void {
    const tail = live.decoder.decode();
    if (tail) this.#write(live, tail);
    this.#addLinks(live, live.links.flush());
    this.#set(live, { ...patch, endedAt: this.#o.now() });
  }
}

function exitCode(info: ExitInfo): { exitCode?: number } {
  if (info.kind !== "exit") return {};
  // A signal-killed process has no code; report the conventional 128 + n where known.
  if (info.code !== null) return { exitCode: info.code };
  return info.signal === "SIGKILL" ? { exitCode: 137 } : { exitCode: 130 };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}
