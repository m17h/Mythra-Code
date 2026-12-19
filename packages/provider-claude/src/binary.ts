// Finding the user's installed `claude`. A GUI-launched engine has a sparse PATH, `where.exe` can
// stall, and installs live in many places, so fixed locations are tried first and every candidate
// is proven by running `--version`.
// quirk: CLAUDE-055, CLAUDE-056
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";
import type { ProcessLauncher } from "@mythra/provider-kit";
import { isShim, resolveShim, type ShimFs } from "./shims.ts";
import { parseVersion } from "./version.ts";

export type BinarySource = "custom" | "native" | "npm" | "winget" | "homebrew" | "path" | "other";

export interface ResolvedBinary {
  path: string;
  version: string;
  source: BinarySource;
}

export interface ResolveBinaryOptions {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  homeDir: string;
  launcher: ProcessLauncher;
  /** Explicit override from settings (1.x `MYTHRA_CODE_CLAUDE_PATH`). */
  override?: string | null;
  /** Child env for the `--version` runs (built from scratch, CLAUDE-001). */
  childEnv: Record<string, string>;
  fs?: ShimFs;
  timeoutMs?: number;
}

/** Runs a program to completion with a deadline and returns its stdout. Never throws. */
export async function runCapture(
  launcher: ProcessLauncher,
  command: string,
  args: string[],
  env: Record<string, string>,
  cwd: string,
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string; timedOut: boolean }> {
  let stdout = "";
  const proc = launcher.spawn({ command, args, cwd, env });
  proc.endInput();
  const read = (async () => {
    for await (const line of proc.lines) stdout += `${line}\n`;
    return (await proc.exited).code;
  })();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((r) => {
    timer = setTimeout(() => r("timeout"), timeoutMs);
  });
  const outcome = await Promise.race([read, timeout]);
  clearTimeout(timer);
  if (outcome === "timeout") {
    proc.kill();
    return { code: null, stdout, timedOut: true };
  }
  return { code: outcome, stdout, timedOut: false };
}

function lookup(env: ResolveBinaryOptions["env"], name: string, win: boolean): string | undefined {
  if (!win) return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

/** Fixed candidates in priority order, each labelled with where it came from. */
export function fixedCandidates(
  o: Pick<ResolveBinaryOptions, "env" | "platform" | "homeDir" | "override">,
): { path: string; source: BinarySource }[] {
  const win = o.platform === "win32";
  const p = win ? win32 : posix;
  const out: { path: string; source: BinarySource }[] = [];
  const custom = o.override ?? lookup(o.env, "MYTHRA_CODE_CLAUDE_PATH", win);
  if (custom) out.push({ path: custom, source: "custom" });
  if (win) {
    out.push({ path: p.join(o.homeDir, ".local", "bin", "claude.exe"), source: "native" });
    const appData = lookup(o.env, "APPDATA", win);
    if (appData) {
      const pkg = p.join(appData, "npm", "node_modules", "@anthropic-ai");
      out.push({ path: p.join(pkg, "claude-code", "bin", "claude.exe"), source: "npm" });
      for (const arch of ["x64", "arm64"]) {
        const platformPkg = p.join(pkg, "claude-code", "node_modules", "@anthropic-ai");
        out.push({
          path: p.join(platformPkg, `claude-code-win32-${arch}`, "claude.exe"),
          source: "npm",
        });
      }
    }
  } else {
    out.push({ path: p.join(o.homeDir, ".local", "bin", "claude"), source: "native" });
    out.push({ path: "/opt/homebrew/bin/claude", source: "homebrew" });
    out.push({ path: "/usr/local/bin/claude", source: "homebrew" });
  }
  return out;
}

/** Last-resort folders after `where.exe` / `command -v`. */
function lateCandidates(o: ResolveBinaryOptions): { path: string; source: BinarySource }[] {
  const win = o.platform === "win32";
  const p = win ? win32 : posix;
  const name = win ? "claude.cmd" : "claude";
  return [".npm-global/bin", ".bun/bin", ".volta/bin"].map((d) => ({
    path: p.join(o.homeDir, ...d.split("/"), d === ".bun/bin" && win ? "claude.exe" : name),
    source: "other" as const,
  }));
}

function labelFor(path: string): BinarySource {
  const lower = path.toLowerCase().replaceAll("\\", "/");
  if (lower.includes("/winget/")) return "winget";
  if (lower.includes("/npm/") || lower.includes("node_modules")) return "npm";
  if (lower.includes("homebrew")) return "homebrew";
  if (lower.includes("/.local/bin/")) return "native";
  return "path";
}

/** PATH lookups: `where.exe` on Windows (honours app execution aliases), a login shell on macOS. */
async function pathCandidates(o: ResolveBinaryOptions, timeoutMs: number): Promise<string[]> {
  if (o.platform === "win32") {
    const root = lookup(o.env, "SYSTEMROOT", true) ?? "C:\\Windows";
    const where = win32.join(root, "System32", "where.exe");
    const r = await runCapture(o.launcher, where, ["claude"], o.childEnv, o.homeDir, timeoutMs);
    return r.stdout.split(/\r?\n/).filter((l) => l.trim() !== "");
  }
  const shell = o.env.SHELL || "/bin/zsh";
  const r = await runCapture(
    o.launcher,
    shell,
    ["-lc", "command -v claude"],
    o.childEnv,
    o.homeDir,
    timeoutMs,
  );
  return r.stdout.split(/\r?\n/).filter((l) => l.startsWith("/"));
}

/**
 * The first candidate that runs and prints a version. Shims are resolved to the program behind
 * them, because the SDK can't launch them. Fixed locations are validated before `where.exe` runs.
 */
export async function resolveClaudeBinary(o: ResolveBinaryOptions): Promise<ResolvedBinary | null> {
  const fs = o.fs;
  const exists = (path: string) => (fs ? fs.exists(path) : existsSync(path));
  const timeoutMs = o.timeoutMs ?? 10_000;
  const seen = new Set<string>();
  const tryOne = async (path: string, source: BinarySource): Promise<ResolvedBinary | null> => {
    let target = path.trim();
    if (o.platform === "win32" && isShim(target)) target = resolveShim(target, fs) ?? "";
    if (!target || seen.has(target.toLowerCase()) || !exists(target)) return null;
    seen.add(target.toLowerCase());
    // cli.js runs through node; anything else runs directly.
    const [cmd, args] = /\.(?:m|c)?js$/i.test(target)
      ? [process.execPath, [target, "--version"]]
      : [target, ["--version"]];
    const r = await runCapture(o.launcher, cmd, args, o.childEnv, o.homeDir, timeoutMs);
    const version = r.code === 0 ? parseVersion(r.stdout) : null;
    return version ? { path: target, version, source } : null;
  };
  for (const c of fixedCandidates(o)) {
    const found = await tryOne(c.path, c.source);
    if (found) return found;
  }
  for (const path of await pathCandidates(o, 3_000).catch(() => [])) {
    const found = await tryOne(path, labelFor(path));
    if (found) return found;
  }
  for (const c of lateCandidates(o)) {
    const found = await tryOne(c.path, c.source);
    if (found) return found;
  }
  return null;
}
