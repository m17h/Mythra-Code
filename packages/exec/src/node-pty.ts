// node-pty, the native module behind the terminal: how it loads, and what it leaves to whoever uses
// it. On Windows a terminal's output crosses two pipes and a worker thread of its own, and an error
// there that nobody listens for ends the whole engine. It offers no way to listen, so this reaches
// into its internals (1.1.0); terminal.test.ts fails when an upgrade changes them.
import { chmodSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Env } from "./spawner.ts";

/** The slice of node-pty this package uses; tests inject a fake. */
export interface PtyProcess {
  readonly pid: number;
  onData(listener: (data: string) => void): unknown;
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): unknown;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}
export interface PtyModule {
  spawn(
    file: string,
    args: string[],
    options: { name: string; cols: number; rows: number; cwd: string; env: Env },
  ): PtyProcess;
}
export type PtyLoader = () => Promise<PtyModule>;

/** Loads the real node-pty (N-API prebuilds for win32-x64/arm64 and macOS). */
export const loadNodePty: PtyLoader = async () => {
  const mod = (await import("node-pty")) as unknown as PtyModule & { default?: PtyModule };
  const spawn = mod.spawn ?? mod.default?.spawn;
  if (typeof spawn !== "function") throw new Error("node-pty has no spawn()");
  if (process.platform === "darwin") letHelperRun();
  return { spawn };
};

/**
 * On a Mac node-pty starts each shell through a small program of its own, and its npm package leaves out
 * that it is one, so nothing would start. The packaged app has it right (desktop.mjs).
 */
// quirk: PLATFORM-105
function letHelperRun(): void {
  const root = dirname(createRequire(import.meta.url).resolve("node-pty/package.json"));
  const helper = join(root, "prebuilds", `darwin-${process.arch}`, "spawn-helper");
  try {
    if (!(statSync(helper).mode & 0o100)) chmodSync(helper, 0o755);
  } catch {
    // Built from source: that one runs.
  }
}

interface ErrorSource {
  on?(event: "error", listener: (err: unknown) => void): unknown;
}

/** Any of it may be missing: in a fake, off Windows, or after an upgrade. */
interface Internals extends ErrorSource {
  /** Windows only. */
  _agent?: {
    /** Set once the shell's process has ended. */
    _exitCode?: number;
    _innerPid?: number;
    _inSocket?: ErrorSource & { destroy?(): void };
    _conoutSocketWorker?: { _worker?: ErrorSource; dispose?(): void };
    resize?(cols: number, rows: number): void;
    _getConsoleProcessList?(): Promise<number[]>;
  };
}

/**
 * For every terminal, right after it started: whatever happens to it from here on, the engine goes
 * on, and nothing is signalled by a PID whose process has ended. `failed` hears of a broken pipe;
 * node-pty then reports the terminal's exit by itself.
 */
export function guardPty(proc: PtyProcess, failed: (err: unknown) => void): void {
  const p = proc as PtyProcess & Internals;
  const agent = p._agent;
  // quirk: PLATFORM-042
  // The output's pipe (node-pty throws its errors unless someone else listens too), the input's, and
  // the worker between the shell and the output's pipe.
  p.on?.("error", failed);
  agent?._inSocket?.on?.("error", failed);
  agent?._conoutSocketWorker?._worker?.on?.("error", failed);
  if (!agent) return;
  const { resize, _getConsoleProcessList: attached } = agent;
  if (resize) {
    // Asked for before the first output, it runs inside the event that brings that output, where
    // nobody can catch what it throws once the shell has ended.
    agent.resize = (cols, rows) => {
      if (agent._exitCode === undefined) resize.call(agent, cols, rows);
    };
  }
  if (attached) {
    // quirk: PLATFORM-027
    // `kill()` signals what a helper finds attached to the console. When the console has closed
    // first, the helper finds nothing, and five seconds later the answer is the shell's old PID.
    agent._getConsoleProcessList = async () => {
      const pids = await attached.call(agent).catch(() => []);
      return agent._exitCode === undefined ? pids : pids.filter((pid) => pid !== agent._innerPid);
    };
  }
}

/**
 * For a terminal nobody watches that comes and goes by itself: `kill()` ends the program it started,
 * which takes its children along, and starts no helper. The helper is a console program of its own, one
 * more for each close, and prints to the engine's stderr when the console closed first. Called after
 * `guardPty`. No-op elsewhere or if node-pty's internals change shape.
 */
// quirk: PLATFORM-027
export function killWithoutHelper(proc: PtyProcess): void {
  const agent = (proc as PtyProcess & Internals)._agent;
  const pid = agent?._innerPid;
  if (!agent?._getConsoleProcessList || !pid) return;
  agent._getConsoleProcessList = async () => (agent._exitCode === undefined ? [pid] : []);
}

/**
 * For a terminal node-pty says has exited: lets go of what 1.1.0 keeps open on Windows then, its
 * worker thread and the input pipe. `kill()` would do that too, but it also starts the helper. It's
 * for a terminal that lost its pipe while the shell runs: that ends the shell and its console.
 * No-op elsewhere or if node-pty's internals change shape.
 */
// quirk: PLATFORM-027
export function releaseAfterExit(proc: PtyProcess): void {
  const agent = (proc as PtyProcess & Internals)._agent;
  if (!agent) return;
  try {
    if (agent._exitCode === undefined) proc.kill();
    agent._conoutSocketWorker?.dispose?.();
    agent._inSocket?.destroy?.();
  } catch {
    // Best effort.
  }
}
