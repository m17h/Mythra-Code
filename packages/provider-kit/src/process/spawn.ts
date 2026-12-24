// Starting and supervising provider processes. In the engine every provider tree runs inside a Job
// Object (Windows) or process group (macOS) through `mythra-spawn run`, so killing the helper kills
// the whole tree. Until the helper's path is configured (and in tests) the launcher spawns directly.
import { spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";
import { ProviderError } from "../errors.ts";
import { AsyncQueue } from "../queue.ts";
import { LineSplitter } from "./lines.ts";

/** `mythra-spawn run [--parent-pid PID] -- program args…` (decisions/0001 §2.5). */
const SPAWN_HELPER_SUBCOMMAND = "run";
const STDERR_TAIL_BYTES = 64 * 1024;
const DEFAULT_DRAIN_MS = 2_000;
const DEFAULT_WRITE_TIMEOUT_MS = 10_000;

export interface ProcessSpec {
  /** Absolute path of the executable; never a bare name or a `.cmd` shim. */
  command: string;
  args: readonly string[];
  cwd: string;
  /** The complete environment (see `buildProviderEnv`); nothing is inherited implicitly. */
  env: Record<string, string>;
  /** Called with each stderr chunk as text; stderr is always drained either way. */
  onStderr?: (text: string) => void;
  /** How long stdout may stay open after the process exits. Default 2 s. */
  drainMs?: number;
  maxLineBytes?: number;
}

export interface ExitInfo {
  code: number | null;
  signal: string | null;
  /** Set when the process could not be started at all. */
  spawnError?: string;
}

export interface ProviderProcess {
  readonly pid: number | undefined;
  /** Whether the tree runs inside a Job Object / process group. */
  readonly contained: boolean;
  /** Stdout as UTF-8 lines; single consumer. Ends at most `drainMs` after the process exits. */
  readonly lines: AsyncIterable<string>;
  /** Resolves when the direct child exits, independently of its pipes. */
  readonly exited: Promise<ExitInfo>;
  hasExited(): boolean;
  /**
   * Writes to stdin, in order, with a deadline. Rejects with `writeTimeout` when the child stops
   * reading (its delivery is then unknown) and with `closed` once stdin is gone.
   */
  write(text: string, options?: { timeoutMs?: number }): Promise<void>;
  endInput(): void;
  /** The last 64 KiB of stderr, for crash messages. */
  stderrTail(): string;
  /** Kills the child we spawned (the helper, hence the whole tree). No-op once it has exited. */
  kill(): void;
}

export interface ProcessLauncher {
  readonly contained: boolean;
  spawn(spec: ProcessSpec): ProviderProcess;
}

export interface LauncherOptions {
  /** Path of `mythra-spawn`. Null or absent: spawn directly (tests, or before the helper ships). */
  helperPath?: string | null;
}

export function createProcessLauncher(options: LauncherOptions = {}): ProcessLauncher {
  const helper = options.helperPath ?? null;
  return {
    contained: helper !== null,
    spawn(spec) {
      const [command, args] =
        helper === null
          ? [spec.command, [...spec.args]]
          : [
              helper,
              [
                SPAWN_HELPER_SUBCOMMAND,
                "--parent-pid",
                String(process.pid),
                "--",
                spec.command,
                ...spec.args,
              ],
            ];
      const child = spawn(command, args, {
        cwd: spec.cwd,
        env: spec.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      return supervise(child, spec, helper !== null);
    },
  };
}

/** What supervising takes of a child process. */
export interface SupervisedChild extends EventEmitter {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  kill(): unknown;
}

export function supervise(
  child: SupervisedChild,
  spec: ProcessSpec,
  contained: boolean,
): ProviderProcess {
  const lines = new AsyncQueue<string>();
  const splitter = new LineSplitter(
    spec.maxLineBytes === undefined ? {} : { maxLineBytes: spec.maxLineBytes },
  );
  let stderr = "";
  let exitInfo: ExitInfo | null = null;
  let stdinOpen = true;
  let writeChain: Promise<void> = Promise.resolve();

  const finishLines = () => {
    if (lines.closed) return;
    for (const l of splitter.end()) lines.push(l);
    lines.close();
  };

  child.stdout.on("data", (chunk: Buffer) => {
    for (const l of splitter.push(chunk)) lines.push(l);
  });
  child.stdout.on("end", finishLines);
  child.stdout.on("error", finishLines);

  // Drain stderr always, so a chatty child never blocks on a full pipe. quirk: PLATFORM-015
  const stderrDecoder = new TextDecoder("utf-8");
  child.stderr.on("data", (chunk: Buffer) => {
    const text = stderrDecoder.decode(chunk, { stream: true });
    stderr = (stderr + text).slice(-STDERR_TAIL_BYTES);
    spec.onStderr?.(text);
  });
  child.stderr.on("error", () => {});

  // EPIPE when the child exits early is expected; the write promise reports it.
  child.stdin.on("error", () => {
    stdinOpen = false;
  });
  child.stdin.on("close", () => {
    stdinOpen = false;
  });

  const exited = new Promise<ExitInfo>((resolve) => {
    const settle = (info: ExitInfo) => {
      if (exitInfo) return;
      exitInfo = info;
      stdinOpen = false;
      resolve(info);
      // A grandchild may hold stdout open after the provider exits: read what was already
      // written for a bounded time, then end the stream anyway. quirk: PLATFORM-001
      if (!lines.closed) {
        const timer = setTimeout(() => {
          child.stdout.destroy();
          finishLines();
        }, spec.drainMs ?? DEFAULT_DRAIN_MS);
        timer.unref();
        child.stdout.once("end", () => clearTimeout(timer));
      }
    };
    // `exit`, not `close`: pipe closure says nothing about the process. quirk: PLATFORM-001
    child.on("exit", (code, signal) => settle({ code, signal }));
    child.on("error", (err) => {
      settle({ code: null, signal: null, spawnError: err.message });
      finishLines();
    });
  });

  const writeOnce = (text: string, timeoutMs: number) =>
    new Promise<void>((resolve, reject) => {
      if (!stdinOpen || child.stdin.destroyed || child.stdin.writableEnded) {
        reject(new ProviderError("closed", "the provider's stdin is closed"));
        return;
      }
      // Bounded: a child that stops reading must not wedge Stop behind this write.
      // quirk: PLATFORM-015
      const timer = setTimeout(() => {
        reject(new ProviderError("writeTimeout", `stdin write not taken within ${timeoutMs} ms`));
      }, timeoutMs);
      child.stdin.write(text, (err) => {
        clearTimeout(timer);
        if (err) reject(new ProviderError("closed", `stdin write failed: ${err.message}`));
        else resolve();
      });
    });

  return {
    pid: child.pid,
    contained,
    lines,
    exited,
    hasExited: () => exitInfo !== null,
    write(text, options) {
      const timeoutMs = options?.timeoutMs ?? DEFAULT_WRITE_TIMEOUT_MS;
      const next = writeChain.then(() => writeOnce(text, timeoutMs));
      writeChain = next.catch(() => {});
      return next;
    },
    endInput() {
      if (stdinOpen && !child.stdin.writableEnded) child.stdin.end();
    },
    stderrTail: () => stderr,
    kill() {
      // Only a child we spawned and that hasn't been reaped, never by PID or image name.
      // quirk: PLATFORM-002
      if (exitInfo || child.exitCode !== null || child.signalCode !== null) return;
      child.kill();
    },
  };
}
