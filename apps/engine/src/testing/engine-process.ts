// The engine as a real child process, for the kill-and-reopen tests (M1.9) and the opt-in live
// smoke: start an entry point on a MYTHRA_HOME, wait for `/health` ready, connect the real client
// the way the shell does, and kill only the PID this process spawned. Process-tree checks compare
// PID *and* creation time, so a reused PID never counts as a descendant or a survivor.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { request } from "node:http";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, type MythraClient } from "@mythra/client";
import { builtScript } from "@mythra/provider-kit";

export const MAIN = fileURLToPath(new URL("../main.ts", import.meta.url));
export const FAKE_MAIN = builtScript(new URL("./fake-engine.ts", import.meta.url));
const WINDOWS = process.platform === "win32";
export const HELPER_NAME = WINDOWS ? "mythra-spawn.exe" : "mythra-spawn";
const HELPER_SOURCE = fileURLToPath(new URL("../../../desktop/mythra-spawn/src", import.meta.url));

export interface EngineInfo {
  port: number;
  pid: number;
  instanceId: string;
  bootstrapSecret: string;
}

export interface EngineProcess {
  child: ChildProcess;
  pid: number;
  info: EngineInfo;
  http(
    method: string,
    path: string,
    o?: { secret?: boolean; body?: unknown },
  ): Promise<{ status: number; body: unknown }>;
  /** SIGKILL (TerminateProcess) for the engine we spawned: a crash, from its point of view. */
  kill(): Promise<void>;
  /** `drain(stop)`, then the exit; kills our PID if it doesn't exit within `ms`. */
  stop(ms?: number): Promise<number | null | "killed">;
  exited: Promise<number | null>;
}

/**
 * mythra-spawn from MYTHRA_SPAWN or the shared Cargo target, or why there's none to trust. A
 * worktree's files all carry the checkout time, so when Git says the helper's sources are
 * unchanged their last commit time is what the build must be newer than.
 */
export function findSpawnHelper(): { bin: string } | { skip: string } {
  if (process.env.MYTHRA_SPAWN) return { bin: process.env.MYTHRA_SPAWN };
  // The same folder as scripts/cargo-env.mjs.
  const caches = WINDOWS
    ? (process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"))
    : join(homedir(), "Library", "Caches");
  const target = process.env.CARGO_TARGET_DIR ?? join(caches, "mythra-dev", "cargo-target");
  const built = ["release", "debug"]
    .map((p) => join(target, p, HELPER_NAME))
    .filter((f) => existsSync(f))
    .map((f) => ({ f, mtime: statSync(f).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)[0];
  const rebuild =
    "run `cargo build -p mythra-spawn` in apps/desktop with CARGO_TARGET_DIR from scripts/cargo-env.mjs";
  if (!built) return { skip: `mythra-spawn isn't built: ${rebuild}` };
  if (built.mtime < sourceTime())
    return { skip: `mythra-spawn is older than its source: ${rebuild}` };
  return { bin: built.f };
}

function sourceTime(): number {
  const git = (...a: string[]) =>
    execFileSync("git", a, { cwd: HELPER_SOURCE, encoding: "utf8", windowsHide: true }).trim();
  try {
    if (git("status", "--porcelain", "--", ".") === "") {
      return Number(git("log", "-1", "--format=%ct", "--", ".")) * 1000;
    }
  } catch {
    // No Git: fall back to the files' own times.
  }
  return Math.max(
    ...readdirSync(HELPER_SOURCE).map((f) => statSync(join(HELPER_SOURCE, f)).mtimeMs),
  );
}

export function httpCall(
  port: number,
  secret: string,
  method: string,
  path: string,
  o: { secret?: boolean; body?: unknown } = {},
): Promise<{ status: number; body: unknown }> {
  return new Promise((done, fail) => {
    const headers: Record<string, string> = {};
    if (o.secret) headers.authorization = `Bearer ${secret}`;
    const body = o.body === undefined ? undefined : JSON.stringify(o.body);
    if (body !== undefined) headers["content-type"] = "application/json";
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => {
        text += d;
      });
      res.on("end", () => {
        let parsed: unknown = text;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {}
        done({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    req.on("error", fail);
    req.end(body);
  });
}

/** What the engine on `home` wrote for its clients; throws while there's none. */
export const readEngineInfo = (home: string): EngineInfo =>
  JSON.parse(readFileSync(join(home, "engine.json"), "utf8")) as EngineInfo;

/** Starts `main` with MYTHRA_HOME = `home` and waits until `/health` says ready. */
export async function startEngineProcess(o: {
  main: string;
  home: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Called with the process as soon as it runs, long before it's ready. */
  spawned?: (child: ChildProcess) => void;
}): Promise<EngineProcess> {
  const env: NodeJS.ProcessEnv = { ...process.env, ...o.env, MYTHRA_HOME: o.home };
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", o.main], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  const pid = child.pid;
  if (!pid) throw new Error("the engine didn't start");
  o.spawned?.(child);
  // An uncaught start-up error only reaches stderr; keep its end for the failure message.
  let stderr = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (d: string) => {
    stderr = (stderr + d).slice(-8_000);
  });
  const exited = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
  const end = Date.now() + (o.timeoutMs ?? 20_000);
  let info: EngineInfo | null = null;
  while (!info) {
    if (child.exitCode !== null || child.signalCode !== null) {
      await exited;
      throw new Error(`engine ${pid} exited ${child.exitCode}${diagnosis(o.home, pid, stderr)}`);
    }
    if (Date.now() > end) {
      child.kill("SIGKILL");
      throw new Error(`engine ${pid} not ready${diagnosis(o.home, pid, stderr)}`);
    }
    try {
      const j = readEngineInfo(o.home);
      if (j.pid === pid) {
        const h = await httpCall(j.port, j.bootstrapSecret, "GET", "/health");
        if ((h.body as { state?: string } | null)?.state === "ready") info = j;
      }
    } catch {
      // Not written yet, or written by the engine before.
    }
    if (!info) await new Promise((r) => setTimeout(r, 50));
  }
  const i = info;
  const kill = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  };
  return {
    child,
    pid,
    info: i,
    exited,
    http: (m, p, opts) => httpCall(i.port, i.bootstrapSecret, m, p, opts),
    kill,
    async stop(ms = 30_000) {
      if (child.exitCode !== null || child.signalCode !== null) return child.exitCode;
      await httpCall(i.port, i.bootstrapSecret, "POST", "/admin/drain", {
        secret: true,
        body: { mode: "stop" },
      }).catch(() => null);
      const code = await Promise.race([
        exited,
        new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms).unref()),
      ]);
      if (code !== "timeout") return code;
      await kill();
      return "killed";
    },
  };
}

/** The last lines this engine logged, for a failure that's hard to reproduce. */
export function engineLog(home: string, pid: number): string {
  let log = "";
  try {
    log = readFileSync(join(home, "logs", "engine.log"), "utf8")
      .split("\n")
      .filter((l) => l.includes(`[${pid}]`))
      .slice(-40)
      .join("\n");
  } catch {
    log = "(no engine.log)";
  }
  return `--- engine.log (this pid) ---\n${log || "(nothing)"}`;
}

const diagnosis = (home: string, pid: number, stderr: string): string =>
  `\n--- stderr ---\n${stderr.trim() || "(empty)"}\n${engineLog(home, pid)}`;

/**
 * The real client the way the shell connects it: every attempt reads `engine.json` again and gets a
 * fresh ticket, so one client follows the engine across a restart (new port, new secret).
 */
export function connectClient(home: string, warn?: (m: string) => void): MythraClient {
  return connect({
    endpoint: async () => {
      const j = readEngineInfo(home);
      const r = await httpCall(j.port, j.bootstrapSecret, "POST", "/auth/ticket", { secret: true });
      if (r.status !== 200) throw new Error(`ticket: HTTP ${r.status}`);
      return {
        url: `ws://127.0.0.1:${j.port}/ws`,
        auth: { kind: "ticket", ticket: (r.body as { ticket: string }).ticket },
      };
    },
    client: { kind: "desktop", version: "9.9.9-test" },
    logger: { warn: (m) => warn?.(m) },
    subscriptionGraceMs: 0,
    backoff: { initialMs: 100, maxMs: 500 },
  });
}

export interface ProcInfo {
  pid: number;
  ppid: number;
  name: string;
  /** Creation time in decimal: a Windows FILETIME (100 ns ticks), or milliseconds, whole seconds only. */
  created: string;
  /** Empty when the system won't say (a protected or already-exiting process). */
  commandLine: string;
}

/** What `ps` says, for macOS: the start time is five words long, in the C locale. */
function psTable(): Map<number, ProcInfo> {
  const out = execFileSync("ps", ["-axww", "-o", "pid=,ppid=,lstart=,command="], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    maxBuffer: 16 * 1024 * 1024,
  });
  const map = new Map<number, ProcInfo>();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+((?:\S+\s+){4}\d{4})\s+(.*)$/.exec(line);
    if (!m) continue;
    const [, pid, ppid, started = "", commandLine = ""] = m;
    map.set(Number(pid), {
      pid: Number(pid),
      ppid: Number(ppid),
      name: basename(commandLine.split(" ")[0] ?? ""),
      created: String(Date.parse(started)),
      commandLine,
    });
  }
  return map;
}

/** Every process, by PID, with its creation time and command line. */
export function processTable(): Map<number, ProcInfo> {
  if (!WINDOWS) return psTable();
  const out = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate,CommandLine | Where-Object { $_.CreationDate } | ForEach-Object { '{0}|{1}|{2}|{3}|{4}' -f $_.ProcessId,$_.ParentProcessId,$_.Name,$_.CreationDate.ToFileTimeUtc(),($_.CommandLine -replace '[\\r\\n]+',' ') }",
    ],
    { encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
  );
  const map = new Map<number, ProcInfo>();
  for (const line of out.split(/\r?\n/)) {
    const [pid, ppid, name, created, ...rest] = line.trim().split("|");
    if (!pid || !created || !/^\d+$/.test(created)) continue;
    const commandLine = rest.join("|");
    map.set(Number(pid), {
      pid: Number(pid),
      ppid: Number(ppid),
      name: name ?? "",
      created,
      commandLine,
    });
  }
  return map;
}

/**
 * The descendants of `root` by parent PID, as they are now. Windows keeps a dead parent's PID in
 * `ParentProcessId`, and that PID can be handed to a new process, so a child only counts when it was
 * created after its parent: otherwise a recycled engine PID adopts unrelated older processes, which
 * then "survive" the engine's kill.
 * quirk: PLATFORM-002
 */
export function descendants(root: number, table = processTable()): ProcInfo[] {
  const rootInfo = table.get(root);
  if (!rootInfo) return [];
  const found: ProcInfo[] = [];
  const queue = [rootInfo];
  while (queue.length) {
    const parent = queue.shift() as ProcInfo;
    for (const proc of table.values()) {
      if (
        proc.ppid === parent.pid &&
        proc.pid !== parent.pid &&
        BigInt(proc.created) >= BigInt(parent.created) &&
        !found.some((f) => f.pid === proc.pid)
      ) {
        found.push(proc);
        queue.push(proc);
      }
    }
  }
  return found;
}

/** Which of `recorded` still run: the same PID with the same creation time. */
export function survivors(recorded: ProcInfo[], table = processTable()): ProcInfo[] {
  return recorded.filter((r) => table.get(r.pid)?.created === r.created);
}

/** A cheap first look: is any recorded PID still a live process at all? */
function anyPidAlive(recorded: ProcInfo[]): boolean {
  return recorded.some((r) => {
    try {
      process.kill(r.pid, 0);
      return true;
    } catch {
      return false;
    }
  });
}

/** One line per process, for a failure message: what it is and how it was started. */
export function describeProcs(procs: ProcInfo[]): string {
  return procs
    .map((p) => `  ${p.pid} (parent ${p.ppid}) ${p.name}: ${p.commandLine || "(no command line)"}`)
    .join("\n");
}

/**
 * Until every recorded process is gone (PID and creation time), or the list of orphans. A killed
 * tree is gone within milliseconds, and the process table takes a second or two on a busy PC: it is
 * asked only about a PID that is still in use after a second, by an orphan or by a new process.
 */
export async function untilGone(recorded: ProcInfo[], timeoutMs = 10_000): Promise<ProcInfo[]> {
  const start = Date.now();
  for (;;) {
    if (!anyPidAlive(recorded)) return [];
    const waited = Date.now() - start;
    if (waited > 1_000) {
      const left = survivors(recorded);
      if (left.length === 0 || waited > timeoutMs) return left;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Polls `fn` until it returns a truthy value (never a fixed sleep). */
export async function until<T>(
  fn: () => T | Promise<T>,
  timeoutMs: number,
  what: string,
): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
