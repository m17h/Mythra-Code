// The optional user terminal (product.md §2.15, lifecycle.md §7): a pty running the user's shell
// in a checkout, with input, resize, output events and a bounded scrollback. node-pty is a native
// module loaded lazily; when it can't load, `open` fails with `TerminalUnavailableError`.
import { randomUUID } from "node:crypto";
import type { TerminalSession } from "@mythra/protocol";
import { LinkDetector, type LinkSpan } from "./links.ts";
import { OutputBuffer } from "./output.ts";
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

export class TerminalUnavailableError extends Error {
  readonly code = "terminalUnavailable";
}

/** Loads the real node-pty (N-API prebuilds for win32-x64/arm64 and macOS). */
export const loadNodePty: PtyLoader = async () => {
  const mod = (await import("node-pty")) as unknown as PtyModule & { default?: PtyModule };
  const spawn = mod.spawn ?? mod.default?.spawn;
  if (typeof spawn !== "function") throw new Error("node-pty has no spawn()");
  return { spawn };
};

export type TerminalStatus = TerminalSession["status"];

export interface TerminalState {
  id: string;
  checkoutKey: string | null;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
  status: TerminalStatus;
  exitCode?: number;
  pid?: number;
}

export type TerminalEvent =
  | { type: "status"; terminal: TerminalState }
  | { type: "output"; terminalId: string; offset: number; data: string }
  | { type: "links"; terminalId: string; links: LinkSpan[] };

export interface OpenTerminalOptions {
  cwd: string;
  cols: number;
  rows: number;
  checkoutKey?: string | null;
  /** Shell executable and arguments; default from the manager. */
  shell?: { file: string; args?: string[] };
  /** The whole environment for this one (a provider's sign-in, M3.38); default the manager's. */
  env?: Env;
}

export interface TerminalManagerOptions {
  loadPty?: PtyLoader;
  /** Scrollback kept per terminal, in bytes. Default 1 MiB. */
  scrollbackBytes?: number;
  shell?: { file: string; args?: string[] };
  env?: Env;
  homeDir?: string;
}

interface Live {
  state: TerminalState;
  pty: PtyProcess;
  scrollback: OutputBuffer;
  links: LinkDetector;
}

export function defaultShell(env: Env = process.env): { file: string; args: string[] } {
  if (process.platform === "win32") return { file: "powershell.exe", args: ["-NoLogo"] };
  return {
    file: env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh"),
    args: ["-l"],
  };
}

const clampSize = (n: number, max: number) => Math.min(max, Math.max(1, Math.floor(n) || 1));

export class TerminalManager {
  readonly #load: PtyLoader;
  readonly #scrollbackBytes: number;
  readonly #shell: { file: string; args?: string[] };
  readonly #env: Env;
  readonly #homeDir: string | undefined;
  readonly #terminals = new Map<string, Live>();
  readonly #listeners = new Set<(e: TerminalEvent) => void>();
  #pty: Promise<PtyModule> | null = null;
  #disposed = false;

  constructor(options: TerminalManagerOptions = {}) {
    this.#load = options.loadPty ?? loadNodePty;
    this.#scrollbackBytes = options.scrollbackBytes ?? 1024 * 1024;
    this.#env = options.env ?? process.env;
    this.#shell = options.shell ?? defaultShell(this.#env);
    this.#homeDir = options.homeDir;
  }

  on(listener: (e: TerminalEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Whether terminals can open here; the error explains why not. */
  async available(): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      await this.#module();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  get(id: string): TerminalState | undefined {
    const live = this.#terminals.get(id);
    return live ? { ...live.state } : undefined;
  }

  list(): TerminalState[] {
    return [...this.#terminals.values()].map((l) => ({ ...l.state }));
  }

  scrollback(id: string): { text: string; size: number; retainedFrom: number } {
    const live = this.#terminals.get(id);
    if (!live) throw new Error(`No terminal ${id}`);
    const b = live.scrollback;
    return { text: b.text(), size: b.size, retainedFrom: b.retainedFrom };
  }

  async open(o: OpenTerminalOptions): Promise<TerminalState> {
    // quirk: PLATFORM-020
    if (this.#disposed) throw new Error("Terminals are shutting down; nothing new opens");
    const pty = await this.#module();
    const shell = o.shell ?? this.#shell;
    const cols = clampSize(o.cols, 1000);
    const rows = clampSize(o.rows, 500);
    const id = randomUUID();
    const state: TerminalState = {
      id,
      checkoutKey: o.checkoutKey ?? null,
      cwd: o.cwd,
      shell: shell.file,
      cols,
      rows,
      status: "opening",
    };
    let proc: PtyProcess;
    try {
      proc = pty.spawn(shell.file, shell.args ?? [], {
        name: "xterm-256color",
        cols,
        rows,
        cwd: o.cwd,
        env: { ...(o.env ?? this.#env), TERM: "xterm-256color", COLORTERM: "truecolor" },
      });
    } catch (e) {
      throw new Error(`Couldn't start ${shell.file}: ${(e as Error).message}`);
    }
    const live: Live = {
      state: { ...state, pid: proc.pid },
      pty: proc,
      scrollback: new OutputBuffer({ capacityBytes: this.#scrollbackBytes }),
      links: new LinkDetector({ cwd: o.cwd, ...(this.#homeDir ? { homeDir: this.#homeDir } : {}) }),
    };
    this.#terminals.set(id, live);
    proc.onData((data) => {
      if (live.state.status === "closed") return;
      const offset = live.scrollback.append(data);
      this.#emit({ type: "output", terminalId: id, offset, data });
      const links = live.links.push(data);
      if (links.length) this.#emit({ type: "links", terminalId: id, links });
    });
    proc.onExit(({ exitCode }) => {
      releaseAfterExit(proc);
      if (live.state.status === "closed") return;
      const links = live.links.flush();
      if (links.length) this.#emit({ type: "links", terminalId: id, links });
      this.#set(live, { status: "exited", exitCode });
    });
    this.#set(live, { status: "open" });
    return { ...live.state };
  }

  /** Stream input; dropped silently if the terminal is gone (protocol.md §4.1). */
  input(id: string, data: string): boolean {
    const live = this.#terminals.get(id);
    if (live?.state.status !== "open") return false;
    live.pty.write(data);
    return true;
  }

  resize(id: string, cols: number, rows: number): boolean {
    const live = this.#terminals.get(id);
    if (live?.state.status !== "open") return false;
    const c = clampSize(cols, 1000);
    const r = clampSize(rows, 500);
    try {
      live.pty.resize(c, r);
    } catch {
      return false; // the pty exited between the check and the call
    }
    live.state.cols = c;
    live.state.rows = r;
    return true;
  }

  /** Close a terminal: kill its pty tree and forget it. */
  close(id: string): void {
    const live = this.#terminals.get(id);
    if (!live) return;
    const wasOpen = live.state.status === "open" || live.state.status === "opening";
    this.#set(live, { status: "closed" });
    this.#terminals.delete(id);
    if (wasOpen) {
      try {
        live.pty.kill();
      } catch {
        // Already gone.
      }
    }
  }

  dispose(): void {
    this.#disposed = true;
    for (const id of [...this.#terminals.keys()]) this.close(id);
  }

  #module(): Promise<PtyModule> {
    this.#pty ??= this.#load().catch((e: unknown) => {
      this.#pty = null;
      throw new TerminalUnavailableError(
        `The terminal isn't available on this install: node-pty didn't load (${(e as Error).message ?? e}).`,
        { cause: e },
      );
    });
    return this.#pty;
  }

  #set(live: Live, patch: Partial<TerminalState>): void {
    Object.assign(live.state, patch);
    const terminal = { ...live.state };
    for (const l of this.#listeners) {
      try {
        l({ type: "status", terminal });
      } catch {
        // A listener's failure never affects the terminal.
      }
    }
  }

  #emit(e: TerminalEvent): void {
    for (const l of this.#listeners) {
      try {
        l(e);
      } catch {
        // As above.
      }
    }
  }
}

/**
 * node-pty 1.1.0 on Windows keeps its conout worker thread (and the input pipe) alive after the
 * shell exits by itself; only `kill()` releases them, and `kill()` after the exit forks a helper
 * that fails, then falls back to signalling the shell's stale PID. So after an exit, release just
 * those handles. No-op elsewhere or if node-pty's internals change shape.
 */
// quirk: PLATFORM-027
function releaseAfterExit(proc: PtyProcess): void {
  const agent = (
    proc as {
      _agent?: {
        _conoutSocketWorker?: { dispose?: () => void };
        _inSocket?: { destroy?: () => void };
      };
    }
  )._agent;
  try {
    agent?._conoutSocketWorker?.dispose?.();
    agent?._inSocket?.destroy?.();
  } catch {
    // Best effort.
  }
}
