// "Sync now": runs Relay's own helper script (`agent-relay/scripts/relay.ps1` or `relay.sh`),
// which asks the Relay app to sync and prints its report. Runs only when called; nothing in this
// package calls it on its own (PLAN.md section 3).
import { spawn } from "node:child_process";
import { detectRelay } from "./detect.ts";
import { defaultRelayEnv, type RelayEnv } from "./env.ts";

/** The helper waits up to ~45 s for the app to start, then for the sync itself. */
export const SYNC_TIMEOUT_MS = 180_000;

export interface RunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type Runner = (command: string, args: string[], timeoutMs: number) => Promise<RunResult>;

export type SyncReport =
  | { ran: false; reason: "no-helper" | "no-script"; message: string }
  | ({ ran: true; ok: boolean; script: string; durationMs: number; report: string } & RunResult);

const MAX_OUTPUT = 256 * 1024;

/** Spawns a child it owns and, on timeout, stops only that child. */
export const defaultRunner: Runner = (command, args, timeoutMs) =>
  new Promise((done) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < MAX_OUTPUT) stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < MAX_OUTPUT) stderr += d.toString("utf8");
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    const finish = (exitCode: number | null, extra = "") => {
      clearTimeout(timer);
      done({ exitCode, stdout, stderr: stderr + extra, timedOut });
    };
    child.on("error", (e) => finish(null, String(e)));
    child.on("close", (code) => finish(code));
  });

export async function syncNow(
  opts: { env?: RelayEnv; timeoutMs?: number; run?: Runner } = {},
): Promise<SyncReport> {
  const env = opts.env ?? defaultRelayEnv();
  const detection = await detectRelay({ env });
  const helpers = detection.helper.roots.filter((r) => r.present);
  if (!helpers.length) {
    return {
      ran: false,
      reason: "no-helper",
      message: "Agent Relay's helper skill isn't installed.",
    };
  }
  const windows = env.platform === "win32";
  const script = helpers.map((h) => (windows ? h.scripts.ps1 : h.scripts.sh)).find(Boolean);
  if (!script) {
    return { ran: false, reason: "no-script", message: "Agent Relay's helper has no sync script." };
  }
  const [command, args] = windows
    ? [
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "sync"],
      ]
    : ["/bin/bash", [script, "sync"]];
  const started = performance.now();
  const r = await (opts.run ?? defaultRunner)(command, args, opts.timeoutMs ?? SYNC_TIMEOUT_MS);
  return {
    ran: true,
    ok: r.exitCode === 0 && !r.timedOut,
    script,
    durationMs: Math.round(performance.now() - started),
    report: r.stdout.trim(),
    ...r,
  };
}
