// Everything in this package that starts a process goes through a `Spawner`. The engine injects the
// `mythra-spawn` Job Object wrapper (createJobSpawner); tests and dev runs use the Node fallback.
import { type ChildProcess, spawn as nodeSpawn } from "node:child_process";
import path from "node:path";

export type Env = Record<string, string | undefined>;

type CommandSpec =
  /** A user-typed command line (Run, checks), run through the platform shell. */
  { kind: "shell"; line: string } | { kind: "argv"; file: string; args: readonly string[] };

interface SpawnRequest {
  command: CommandSpec;
  cwd: string;
  env?: Env;
}

export type ExitInfo =
  | { kind: "exit"; code: number | null; signal: string | null }
  /** The process never started (ENOENT, EACCES, a refused wrapper). */
  | { kind: "error"; message: string };

export interface SpawnedProcess {
  readonly pid: number | undefined;
  onStdout(listener: (chunk: Buffer) => void): void;
  onStderr(listener: (chunk: Buffer) => void): void;
  /** Resolves once the direct child exited and its pipes drained (or the drain grace ran out). */
  readonly exited: Promise<ExitInfo>;
  /** Ask the tree to stop (SIGINT to the group). False when the platform can't, so kill instead. */
  interrupt(): boolean;
  /** Kill the whole tree. Resolves when the kill was issued; await `exited` for the exit. */
  killTree(): Promise<void>;
}

export interface Spawner {
  spawn(request: SpawnRequest): SpawnedProcess;
}

/** How long to keep reading pipes after the direct child exited. */
const PIPE_GRACE_MS = 2_000;
/** How long `killTree()` waits for the fallback's `taskkill`, a process that can stall. */
const KILL_WAIT_MS = 3_000;
/** When a `taskkill` that never ends is given up on, and only the direct child is ended. */
const KILL_GIVE_UP_MS = 30_000;
const isWindows = process.platform === "win32";

/** The argv for a command spec on this platform. */
function resolveCommand(command: CommandSpec): {
  file: string;
  args: string[];
  verbatim: boolean;
} {
  if (command.kind === "argv")
    return { file: command.file, args: [...command.args], verbatim: false };
  if (isWindows) {
    // quirk: PLATFORM-008
    // `/d` skips AutoRun, `/s` keeps the quotes inside the line; the line goes in verbatim.
    const root = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";
    return {
      file: path.win32.join(root, "System32", "cmd.exe"),
      args: ["/d", "/s", "/c", `"${command.line}"`],
      verbatim: true,
    };
  }
  const shell = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  // The login shell reads the user's files, and macOS's own puts the system's folders in front of the PATH
  // it's given. So that one goes back in front (`launch` passes it); fish and others keep what they made.
  // quirk: PLATFORM-005
  const line = /(?:^|\/)(?:zsh|bash|sh|dash|ksh)$/.test(shell)
    ? `export PATH="\${MYTHRA_PATH:+$MYTHRA_PATH:}$PATH"; unset MYTHRA_PATH\n${command.line}`
    : command.line;
  return { file: shell, args: ["-lc", line], verbatim: false };
}

interface Launch {
  file: string;
  args: string[];
  verbatim: boolean;
  /** A POSIX process group, so the group can be signalled. */
  group: boolean;
}

function wrap(
  child: ChildProcess,
  group: boolean,
  kill: (child: ChildProcess, reaped: () => boolean) => Promise<void>,
): SpawnedProcess {
  let reaped = false;
  const exited = new Promise<ExitInfo>((resolve) => {
    let settled = false;
    const settle = (info: ExitInfo) => {
      if (settled) return;
      settled = true;
      resolve(info);
    };
    child.once("error", (e) => {
      if (child.pid === undefined) settle({ kind: "error", message: e.message });
    });
    // quirk: PLATFORM-001
    // The direct child's exit is watched apart from its pipes: a grandchild can hold stdout open
    // forever. After the exit, already-written output gets a bounded grace, then the pipes end.
    child.once("exit", (code, signal) => {
      reaped = true;
      const info: ExitInfo = { kind: "exit", code, signal };
      const timer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        settle(info);
      }, PIPE_GRACE_MS);
      timer.unref();
      child.once("close", () => {
        clearTimeout(timer);
        settle(info);
      });
    });
  });
  return {
    pid: child.pid,
    onStdout: (l) => child.stdout?.on("data", l),
    onStderr: (l) => child.stderr?.on("data", l),
    exited,
    interrupt() {
      if (isWindows || !group || reaped || child.pid === undefined) return false;
      try {
        process.kill(-child.pid, "SIGINT");
        return true;
      } catch {
        return false;
      }
    },
    killTree: () => kill(child, () => reaped),
  };
}

function launch(l: Launch, request: SpawnRequest): ChildProcess {
  const env = (request.env ?? process.env) as NodeJS.ProcessEnv;
  const login = !isWindows && request.command.kind === "shell";
  const child = nodeSpawn(l.file, l.args, {
    cwd: request.cwd,
    env: login ? { ...env, MYTHRA_PATH: env.PATH } : env,
    stdio: ["ignore", "pipe", "pipe"],
    // quirk: PLATFORM-004
    windowsHide: true,
    windowsVerbatimArguments: l.verbatim,
    detached: l.group,
  });
  // A spawn failure arrives as an 'error' event; `wrap` reports it through `exited`.
  child.on("error", () => {});
  return child;
}

/**
 * Tree kill for the Node fallback. quirk: PLATFORM-002
 * Only a direct child this spawner started and that hasn't been reaped is signalled, so its PID
 * can't have been reused. Windows walks the tree with `taskkill /T`; POSIX signals the process
 * group created at spawn.
 */
async function fallbackKill(
  child: ChildProcess,
  reaped: () => boolean,
  waitMs: number,
): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || reaped()) return;
  if (!isWindows) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
    return;
  }
  const root = process.env.SystemRoot ?? "C:\\Windows";
  const tk = nodeSpawn(
    path.win32.join(root, "System32", "taskkill.exe"),
    ["/PID", String(pid), "/T", "/F"],
    { stdio: "ignore", windowsHide: true },
  );
  // quirk: PLATFORM-037
  // taskkill finds the tree through the direct child and ends that one last. So a slow taskkill goes
  // on after the wait, and the child is ended only once taskkill is over: ending the two of them
  // early would orphan everything below. When the child is gone, so is the tree, and its PID is no
  // longer ours to name.
  child.once("exit", () => tk.kill());
  await new Promise<void>((resolve) => {
    const wait = setTimeout(resolve, waitMs);
    const giveUp = setTimeout(() => tk.kill(), KILL_GIVE_UP_MS);
    giveUp.unref();
    const done = () => {
      clearTimeout(wait);
      clearTimeout(giveUp);
      // taskkill can miss a child that is mid-exit; the direct child is still ours to end.
      if (!reaped()) child.kill();
      resolve();
    };
    tk.once("exit", done);
    tk.once("error", done);
  });
}

/**
 * The Node `child_process` spawner, for dev runs, tests and the case where `mythra-spawn` is
 * missing. Not contained: a grandchild that detaches itself can escape `taskkill /T`.
 */
export function createNodeSpawner(options: { killWaitMs?: number } = {}): Spawner {
  const waitMs = options.killWaitMs ?? KILL_WAIT_MS;
  return {
    spawn(request) {
      const r = resolveCommand(request.command);
      const group = !isWindows;
      const child = launch({ ...r, group }, request);
      return wrap(child, group, (c, reaped) => fallbackKill(c, reaped, waitMs));
    },
  };
}

export interface JobSpawnerOptions {
  /** Path of the `mythra-spawn` helper. */
  binary: string;
  /** The engine's PID, so the helper kills the tree if the engine dies. Default `process.pid`. */
  parentPid?: number;
  /**
   * The helper's argv for a target command. Default `run --parent-pid <pid> -- <file> ...args`;
   * a verbatim (cmd.exe) line is passed with `--raw-args` so the helper doesn't re-quote it.
   */
  helperArgs?: (target: { file: string; args: string[]; verbatim: boolean }) => string[];
}

/**
 * The `mythra-spawn` wrapper. The helper puts itself in a Job Object with kill-on-close before it
 * starts the command, so the whole tree is born contained (PLATFORM-003). Stopping terminates the
 * helper, a direct child the engine still owns; closing its job handle kills every descendant.
 */
export function createJobSpawner(options: JobSpawnerOptions): Spawner {
  const parentPid = options.parentPid ?? process.pid;
  const helperArgs =
    options.helperArgs ??
    ((t) => [
      "run",
      "--parent-pid",
      String(parentPid),
      ...(t.verbatim ? ["--raw-args"] : []),
      "--",
      t.file,
      ...t.args,
    ]);
  return {
    spawn(request) {
      const target = resolveCommand(request.command);
      const child = launch(
        { file: options.binary, args: helperArgs(target), verbatim: false, group: false },
        request,
      );
      return wrap(child, false, async (c, reaped) => {
        if (!reaped()) c.kill();
      });
    },
  };
}
