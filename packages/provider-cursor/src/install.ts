// Finding the Cursor Agent CLI, passively: no process runs here. The installer keeps every
// downloaded build under `versions/<YYYY.MM.DD[-HH-MM-SS]-commit>/` with its own Node and
// `index.js`; its launchers (`cursor-agent.cmd`, `agent.cmd` and PowerShell scripts on Windows)
// only pick the newest build and run that Node.
import { existsSync, readdirSync } from "node:fs";
import { posix, win32 } from "node:path";

/** The oldest build the adapter was checked against (its ACP source and handshake). */
export const MIN_CURSOR_VERSION = "2026.08.11";

export interface CursorInstall {
  /** The install folder holding `versions/`. */
  root: string;
  /** The build's folder name, which is also its version: `2026.08.11-e8db854`. */
  version: string;
  /** The build's own Node executable. */
  node: string;
  /** The CLI entry point that Node runs. */
  entry: string;
}

const VERSION_DIR = /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-(\d{2})-(\d{2})-(\d{2}))?-[a-f0-9]+$/;

const lookup = (env: Readonly<Record<string, string | undefined>>, name: string) => {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
};

/** Where the official installer puts the CLI. */
export function installRoot(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homeDir: string,
): string {
  if (platform === "win32") {
    const local = lookup(env, "LOCALAPPDATA") ?? win32.join(homeDir, "AppData", "Local");
    return win32.join(local, "cursor-agent");
  }
  return posix.join(homeDir, ".local", "share", "cursor-agent");
}

/** `[date, time]` from a build folder name, for ordering; null when it isn't a build folder. */
export function buildKey(name: string): [number, number] | null {
  const m = VERSION_DIR.exec(name);
  if (!m) return null;
  const pad = (s: string | undefined) => (s ?? "").padStart(2, "0");
  const date = Number(`${m[1]}${pad(m[2])}${pad(m[3])}`);
  const time = m[4] ? Number(`${m[4]}${m[5]}${m[6]}`) : 0;
  return [date, time];
}

/** `a < b` for build versions, by date and build time (the commit part doesn't order). */
export function versionLess(a: string, b: string): boolean {
  const ka = buildKey(a) ?? dateKey(a);
  const kb = buildKey(b) ?? dateKey(b);
  if (!ka || !kb) return false;
  return ka[0] !== kb[0] ? ka[0] < kb[0] : ka[1] < kb[1];
}

function dateKey(v: string): [number, number] | null {
  const m = /^(\d{4})\.(\d{1,2})\.(\d{1,2})$/.exec(v);
  return m ? [Number(`${m[1]}${m[2]?.padStart(2, "0")}${m[3]?.padStart(2, "0")}`), 0] : null;
}

/**
 * The newest complete build, launched as `<build>/node(.exe) <build>/index.js` directly: the
 * `.cmd` and PowerShell launchers would put the prompt through cmd.exe and a console window.
 * quirk: CURSOR-001
 */
export function findCursor(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homeDir: string,
): CursorInstall | null {
  const p = platform === "win32" ? win32 : posix;
  const root = installRoot(env, platform, homeDir);
  let names: string[];
  try {
    names = readdirSync(p.join(root, "versions"));
  } catch {
    return null;
  }
  const builds = names
    .flatMap((name) => {
      const key = buildKey(name);
      return key ? [{ name, key }] : [];
    })
    .sort((a, b) => b.key[0] - a.key[0] || b.key[1] - a.key[1] || b.name.localeCompare(a.name));
  for (const { name } of builds) {
    const dir = p.join(root, "versions", name);
    const node = p.join(dir, platform === "win32" ? "node.exe" : "node");
    const entry = p.join(dir, "index.js");
    if (existsSync(node) && existsSync(entry)) return { root, version: name, node, entry };
  }
  return null;
}
