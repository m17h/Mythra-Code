// The ExecPort: whether a recorded process is still the one that was recorded, by pid + start time
// + exe path (lease quarantine, lifecycle.md L7/L8). A reused PID never counts as alive, and nothing
// is matched or killed by image name (I-E6).
import { execFile } from "node:child_process";
import type { engine as core } from "@mythra/core";

type ExecPort = core.ExecPort;
type VerifiedProcess = core.VerifiedProcess;

export interface SeenProcess {
  /** ISO time the process started. */
  startTime: string;
  exePath: string;
}

/** Start times taken by different APIs differ by rounding; the shell allows the same 5 s. */
const START_TOLERANCE_MS = 5_000;
const QUERY_TIMEOUT_MS = 10_000;

export function createExecPort(
  describe: (pid: number) => Promise<SeenProcess | null> = describeProcess,
): ExecPort {
  return {
    async isAlive(p) {
      const seen = await describe(p.pid);
      return seen !== null && matches(seen, p);
    },
    async killTree(p) {
      // A verified kill needs one handle for the check and the kill, or the PID can be reused in
      // between: that belongs in mythra-spawn, which doesn't offer it yet (checkout quarantine's
      // "terminate", L9). Until then the engine refuses rather than kill by a bare PID.
      throw new Error(`refusing to kill pid ${p.pid}: verified kill isn't available yet`);
    },
  };
}

export function matches(seen: SeenProcess, p: VerifiedProcess): boolean {
  const a = Date.parse(seen.startTime);
  const b = Date.parse(p.startTime);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) > START_TOLERANCE_MS) {
    return false;
  }
  const norm = (s: string) => (process.platform === "win32" ? s.toLowerCase() : s);
  return norm(seen.exePath) === norm(p.exePath);
}

/** The start time and image path of `pid` now, or null when there is no such process. */
export async function describeProcess(pid: number): Promise<SeenProcess | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === "win32") {
    const script =
      `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; ` +
      "if ($p) { $p.CreationDate.ToUniversalTime().ToString('o'); $p.ExecutablePath }";
    const out = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
    const [start, exe] = out.split(/\r?\n/).map((l) => l.trim());
    return start && exe ? { startTime: start, exePath: exe } : null;
  }
  const [start, exe] = await Promise.all([
    run("ps", ["-o", "lstart=", "-p", String(pid)]),
    run("ps", ["-o", "comm=", "-p", String(pid)]),
  ]);
  const at = Date.parse(start.trim());
  return Number.isFinite(at) && exe.trim()
    ? { startTime: new Date(at).toISOString(), exePath: exe.trim() }
    : null;
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((done) => {
    execFile(
      file,
      args,
      // `ps` writes dates in the user's language otherwise.
      {
        timeout: QUERY_TIMEOUT_MS,
        windowsHide: true,
        encoding: "utf8",
        env: { ...process.env, LC_ALL: "C" },
      },
      (_err, stdout) => done(String(stdout ?? "")),
    );
  });
}
