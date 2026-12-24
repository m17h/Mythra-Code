import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { GitError } from "./errors.ts";
import { ASKS_IGNORED, FinderFiles } from "./finder-files.ts";
import type { GitHubAccess } from "./github-url.ts";
import { indexLocked, lockIn } from "./index-lock.ts";
import { toChildPath } from "./paths.ts";

export type Env = Record<string, string | undefined>;

export interface GitOptions {
  /** The git executable. Default: the first on the PATH in `env` (`gitProgram`). */
  binary?: string;
  /** Base environment, default `process.env`. Inherited `GIT_*` variables are always removed. */
  env?: Env;
  /** Default per-command deadline. */
  timeoutMs?: number;
  /** Default: this computer's. */
  platform?: NodeJS.Platform;
}

export interface RunOptions {
  cwd: string;
  /** Variables set after the environment is cleaned, e.g. `GIT_INDEX_FILE` for a snapshot. */
  env?: Env;
  input?: string | Uint8Array;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** Cut stdout at `maxOutputBytes` and stop the child instead of failing. */
  truncateOutput?: boolean;
  /** Exit codes that aren't failures. Default `[0]`. */
  okCodes?: readonly number[];
  signal?: AbortSignal;
  /** Told what stderr says as it comes (a clone's progress); then its end is kept, not its start. */
  onStderr?: (text: string) => void;
  /** Git's own options, in front of the command. */
  before?: readonly string[];
}

export interface RunResult {
  code: number;
  stdout: Buffer;
  stderr: string;
  truncated: boolean;
}

export interface Git {
  run(args: readonly string[], options: RunOptions): Promise<RunResult>;
  /** Stdout as UTF-8 with exactly one trailing newline removed, never trimmed (GIT-007). */
  text(args: readonly string[], options: RunOptions): Promise<string>;
  /** Mythra's sign-in to GitHub, which `runNetwork` uses. */
  readonly github?: GitHubAccess;
  /** Whose folders may bring settings and hooks along, for `runNetwork`; without it, all. */
  readonly trust?: Trust;
}

export interface Trust {
  /** Whether the user trusts the project whose folder `cwd` is. */
  trusts(cwd: string): Promise<boolean>;
  /** Mythra's own folder for private repositories (`inPrivateRepo`): not one that an agent can write to. */
  dir?: string;
}

const DEFAULT_TIMEOUT_MS = 60_000;
/** For commands that write a work tree. A big one takes long, and the limit cuts them off halfway. */
export const CHECKOUT_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_MAX_OUTPUT = 64 * 1024 * 1024;
export const MAX_STDERR = 64 * 1024;
/** How long to keep reading pipes after git itself exited. */
const PIPE_GRACE_MS = 2_000;
const WINDOWS_COMMAND_LINE_LIMIT = 32_767;
const COMMAND_LINE_MARGIN = 2_048;

// quirk: PLATFORM-038
/**
 * On Windows these end with the engine when it's killed; every other command goes on and finishes,
 * as it may be halfway through the user's files, index or branches. Cut short, these leave nothing
 * half done: they read, fill an index of Mythra's own, make an object, or talk to a remote (a clone's
 * folder is new, and nobody uses it yet). They
 * also start the user's own programs (filters, SSH, GnuPG), some of them after every turn, and those
 * may open a window unless Git has a console to share with them (PLATFORM-004).
 */
const ENDS_WITH_ENGINE: ReadonlySet<string> = new Set([
  "add",
  "clone",
  "commit-tree",
  "fetch",
  "lfs",
  "ls-remote",
  "push",
  "status",
  "write-tree",
]);

// quirk: GIT-002
// Every command runs with these, so a repository's config can't start a program on a read.
const SAFETY_ARGS: readonly string[] = [
  "--no-pager",
  "--no-optional-locks",
  "--literal-pathspecs",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
  "-c",
  "color.ui=false",
  "-c",
  "core.pager=cat",
  "-c",
  "diff.external=",
  "-c",
  "log.showSignature=false",
];

// quirk: GIT-010
// Worktrees under app data plus deep node_modules pass MAX_PATH; Git for Windows needs this.
const PLATFORM_ARGS: readonly string[] =
  process.platform === "win32" ? ["-c", "core.longpaths=true"] : [];

/**
 * The environment for a git child: every inherited `GIT_*` variable removed, so nothing points
 * the command at another repository, index or config, plus a stable locale for messages.
 * quirk: GIT-003
 */
export function gitChildEnv(base: Env, extra: Env = {}): Env {
  const env: Env = {};
  for (const [key, value] of Object.entries(base)) {
    if (!/^GIT_/i.test(key)) env[key] = value;
  }
  env.LC_ALL = "C";
  env.LANG = "C";
  env.GIT_TERMINAL_PROMPT = "0";
  return { ...env, ...extra };
}

/**
 * Length of a command line as Windows counts it: UTF-16 units, one extra per `"` and `\`, and
 * quotes plus a separator per argument.
 * quirk: PLATFORM-006
 */
function windowsCommandLineLength(argv: readonly string[]): number {
  let n = 0;
  for (const arg of argv) {
    n += arg.length + 3;
    for (const ch of arg) if (ch === '"' || ch === "\\") n++;
  }
  return n;
}

function dropTrailingNewline(s: string): string {
  return s.endsWith("\n") ? s.slice(0, -1) : s;
}

/**
 * The program that `git` on this PATH ends up running. Git for Windows puts a launcher there
 * (`cmd\git.exe`), which starts the real one as a second process for every command; so when the
 * PATH's first Git is that launcher, this is the real one beside it.
 * quirk: GIT-027
 */
export function gitProgram(env: Env, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return "git";
  const list = Object.entries(env).find(([name]) => name.toUpperCase() === "PATH")?.[1] ?? "";
  const dirs = list.split(";").flatMap((dir) => dir.replaceAll('"', "") || []);
  const first = dirs.find((dir) => existsSync(path.join(dir, "git.exe")));
  const real = ["mingw64", "clangarm64", "mingw32"]
    .map((arch) => path.join(first ?? "", "..", arch, "bin", "git.exe"))
    .find((file) => first && existsSync(file));
  return real ?? "git";
}

export function createGit(options: GitOptions = {}): Git {
  const baseEnv = options.env ?? process.env;
  const binary = options.binary ?? gitProgram(baseEnv);
  const defaultTimeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const plain = (args: readonly string[], o: RunOptions) =>
    runGit(binary, baseEnv, defaultTimeout, args, o);
  const finder =
    (options.platform ?? process.platform) === "darwin" &&
    new FinderFiles(baseEnv, async (cwd) => {
      const key = ["config", "--type=path", "--get", "core.excludesFile"];
      return dropTrailingNewline(
        (await plain(key, { cwd, okCodes: [0, 1] })).stdout.toString("utf8"),
      );
    });
  const run: Git["run"] = async (args, o) => {
    if (!finder || !ASKS_IGNORED.has(args[0] ?? "")) return plain(args, o);
    return plain(args, { ...o, before: await finder.args(o.cwd).catch(() => []) });
  };
  return {
    run,
    async text(args, o) {
      return dropTrailingNewline((await run(args, o)).stdout.toString("utf8"));
    },
  };
}

function runGit(
  binary: string,
  baseEnv: Env,
  defaultTimeout: number,
  args: readonly string[],
  o: RunOptions,
): Promise<RunResult> {
  // quirk: GIT-042
  // Git LFS asks Git for its files with a pathspec that's a pattern: taken literally, it finds none.
  const patterns = args[0] === "lfs" ? ["--no-literal-pathspecs"] : [];
  const argv = [...PLATFORM_ARGS, ...SAFETY_ARGS, ...patterns, ...(o.before ?? []), ...args];
  if (
    windowsCommandLineLength([binary, ...argv]) >
    WINDOWS_COMMAND_LINE_LIMIT - COMMAND_LINE_MARGIN
  ) {
    return Promise.reject(
      new GitError("argv-too-long", `git ${args[0] ?? ""}: command line too long`, { args }),
    );
  }
  const maxOut = o.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
  const okCodes = o.okCodes ?? [0];
  const timeoutMs = o.timeoutMs ?? defaultTimeout;

  return new Promise<RunResult>((resolve, reject) => {
    const child = spawn(binary, argv, {
      cwd: toChildPath(o.cwd),
      env: gitChildEnv(baseEnv, o.env),
      stdio: ["pipe", "pipe", "pipe"],
      // quirk: PLATFORM-038
      // Node ends its direct children with the engine on Windows, except detached ones.
      // quirk: PLATFORM-004
      // Those have no console, and the others share the engine's own hidden one. Not `windowsHide`:
      // with that, Windows starts a console host for every command, which takes almost as long as
      // the command does.
      detached: process.platform === "win32" && !ENDS_WITH_ENGINE.has(args[0] ?? ""),
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outLen = 0;
    let errLen = 0;
    let truncated = false;
    let failure: GitError | null = null;
    let settled = false;
    let exitCode: number | null = null;
    let graceTimer: NodeJS.Timeout | undefined;

    // Only ever the direct child this call spawned and still owns.
    const stop = (e: GitError | null) => {
      if (e && !failure) failure = e;
      child.kill();
    };
    const timer = setTimeout(
      () =>
        stop(
          new GitError("timeout", `git ${args[0] ?? ""} timed out after ${timeoutMs} ms`, { args }),
        ),
      timeoutMs,
    );
    const onAbort = () =>
      stop(new GitError("aborted", `git ${args[0] ?? ""} was aborted`, { args }));
    o.signal?.addEventListener("abort", onAbort, { once: true });
    if (o.signal?.aborted) onAbort();

    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      o.signal?.removeEventListener("abort", onAbort);
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (failure) return reject(failure);
      const stderr = Buffer.concat(err).toString("utf8");
      const code = exitCode ?? -1;
      const stdout = Buffer.concat(out);
      if (!truncated && !okCodes.includes(code)) return reject(failed(args, code, stderr));
      resolve({ code, stdout, stderr, truncated });
    };

    child.stdout.on("data", (b: Buffer) => {
      if (truncated || failure) return;
      if (outLen + b.length > maxOut) {
        if (o.truncateOutput) {
          out.push(b.subarray(0, maxOut - outLen));
          outLen = maxOut;
          truncated = true;
          stop(null);
        } else {
          stop(
            new GitError("output-too-large", `git ${args[0] ?? ""}: output over ${maxOut} bytes`, {
              args,
            }),
          );
        }
        return;
      }
      out.push(b);
      outLen += b.length;
    });
    child.stderr.on("data", (b: Buffer) => {
      o.onStderr?.(b.toString("utf8"));
      while (o.onStderr && errLen >= MAX_STDERR) errLen -= err.shift()?.length ?? errLen;
      if (errLen < MAX_STDERR) {
        err.push(b);
        errLen += b.length;
      }
    });
    child.on("error", (cause) => {
      if (!failure) {
        failure = new GitError("spawn-failed", `Couldn't run ${binary}: ${cause.message}`, {
          args,
          cause,
        });
      }
      if (child.pid === undefined) settle();
    });
    // quirk: PLATFORM-001
    // A hook's descendant can hold the pipes open after git exits: read on briefly, then stop.
    child.on("exit", (code) => {
      exitCode = code;
      graceTimer = setTimeout(settle, PIPE_GRACE_MS);
    });
    child.on("close", (code) => {
      exitCode ??= code;
      settle();
    });

    // quirk: PLATFORM-015
    // stdin is written while both pipes drain; a broken pipe from an early exit isn't the error.
    child.stdin.on("error", () => {});
    child.stdin.end(o.input === undefined ? undefined : o.input);
  });
}

/** The error for a command that ended with `code`. */
export function failed(args: readonly string[], code: number, stderr: string): GitError {
  const lock = lockIn(stderr);
  if (lock !== null) return indexLocked(lock, stderr, args);
  const firstLine = stderr.split(/\r?\n/).find((l) => l.trim() !== "") ?? `exit code ${code}`;
  const notRepo = /not a git repository/i.test(stderr);
  return new GitError(notRepo ? "not-a-repo" : "git-failed", `git ${args[0] ?? ""}: ${firstLine}`, {
    args,
    exitCode: code,
    stderr,
  });
}
