// The Git commands running on this computer, and whether one may be using a repository. Only ever a
// look: nothing here ends a process.
import { execFile } from "node:child_process";
import path from "node:path";
import { normalizePath, resolveRealPath } from "./paths.ts";

export interface GitProcess {
  pid: number;
  /** When it started, in ms; null when the system didn't say. */
  startedAt: number | null;
  /** Its command line as the system has it. */
  command: string;
  /** The folder it runs in; null where that can't be read (always on Windows). */
  cwd: string | null;
}

const QUERY_TIMEOUT_MS = 15_000;

/** Every running Git command. Rejects when the system can't be asked: that isn't "none". */
export async function gitProcesses(): Promise<GitProcess[]> {
  return process.platform === "win32" ? onWindows() : onUnix();
}

// quirk: PLATFORM-064
async function onWindows(): Promise<GitProcess[]> {
  const script =
    "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; " +
    "Get-CimInstance Win32_Process -Filter \"Name = 'git.exe'\" | ForEach-Object { " +
    "$at = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { '-' }; " +
    "\"$($_.ProcessId) $at $($_.CommandLine)\" }; 'end'";
  const out = await ask("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  const lines = out.split(/\r?\n/).filter((l) => l !== "");
  if (lines.pop() !== "end") throw new Error("The list of running programs was cut short");
  return lines.flatMap((line) => {
    // A command line can hold line breaks; what follows one isn't a process.
    const m = /^(\d+) (\S+) (.*)$/.exec(line);
    if (!m) return [];
    const at = Date.parse(m[2] ?? "");
    const startedAt = Number.isFinite(at) ? at : null;
    return [{ pid: Number(m[1]), startedAt, command: m[3] ?? "", cwd: null }];
  });
}

async function onUnix(): Promise<GitProcess[]> {
  const out = await ask("ps", ["-axww", "-o", "pid=,lstart=,command="]);
  const found = out.split("\n").flatMap((line) => {
    // `lstart` is five words: "Wed Dec 23 10:11:12 2026".
    const m = /^\s*(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\d{4})\s+(.*)$/.exec(line);
    const command = m?.[3] ?? "";
    if (!m || path.basename(command.split(" ")[0] ?? "") !== "git") return [];
    const at = Date.parse(m[2] ?? "");
    return [{ pid: Number(m[1]), startedAt: Number.isFinite(at) ? at : null, command }];
  });
  if (found.length === 0) return [];
  const pids = found.map((p) => p.pid).join(",");
  // It exits 1 when one of them has ended since, and prints the rest.
  const dirs = await ask("lsof", ["-a", "-d", "cwd", "-p", pids, "-Fpn"]).catch(() => "");
  const cwd = new Map<number, string>();
  let pid = 0;
  for (const line of dirs.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n/")) cwd.set(pid, line.slice(1));
  }
  return found.map((p) => ({ ...p, cwd: cwd.get(p.pid) ?? null }));
}

function ask(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // `ps` writes dates in the user's language otherwise.
    const env = process.platform === "win32" ? process.env : { ...process.env, LC_ALL: "C" };
    const o = { timeout: QUERY_TIMEOUT_MS, windowsHide: true, encoding: "utf8" as const, env };
    execFile(file, args, { ...o, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
  });
}

const fold = (p: string) => {
  const slashes = p.replaceAll("\\", "/");
  return process.platform === "win32" ? slashes.toLowerCase() : slashes;
};

/** Whether `text` names `root` or something in it. */
function names(text: string, root: string): boolean {
  const [t, r] = [fold(text), fold(root)];
  for (let at = t.indexOf(r); at >= 0; at = t.indexOf(r, at + 1)) {
    if (/^(?:$|[/"'\s])/.test(t.slice(at + r.length))) return true;
  }
  return false;
}

/** The folder its `-C` names, when the command line alone says which one that is. */
function startFolder(command: string): string | null {
  const m = /\s-C\s+(?:"([^"]+)"|(\S+))/.exec(command);
  const dir = m?.[1] ?? m?.[2];
  if (!dir) return null;
  // `/c/Users/…` is Git Bash's own spelling, which only it can resolve.
  const absolute = process.platform === "win32" ? /^[a-z]:[\\/]/i.test(dir) : dir.startsWith("/");
  return absolute ? dir : null;
}

/**
 * Whether a Git command works in one of these folders (a repository's checkout and Git folders).
 * `unknown`: it doesn't say where it runs, and the system doesn't either.
 */
export async function worksIn(
  p: GitProcess,
  roots: readonly string[],
): Promise<"here" | "elsewhere" | "unknown"> {
  const real = await Promise.all(roots.map((r) => resolveRealPath(r).catch(() => r)));
  const all = [...roots, ...real].map(normalizePath);
  if (all.some((r) => names(p.command, r) || (p.cwd !== null && names(p.cwd, r)))) return "here";
  const at = startFolder(p.command);
  if (at !== null) {
    // Another spelling of the same folder (a link, a short name) doesn't look like it.
    const dir = await resolveRealPath(at).catch(() => null);
    if (dir === null) return "unknown";
    return all.some((r) => names(dir, r)) ? "here" : "elsewhere";
  }
  return p.cwd === null ? "unknown" : "elsewhere";
}
