// Finding the Codex executable and reading its version, passively: `--version` only, bounded.
import { existsSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";
import { buildProviderEnv, envValue, type ProcessLauncher } from "@mythra/provider-kit";

export interface Candidate {
  path: string;
  source: "override" | "official" | "npm" | "macApp" | "known" | "path";
}

export interface FoundCodex {
  path: string;
  version: string;
  source: Candidate["source"];
  identity: string;
}

/**
 * Candidates in order: the override, the official installer, npm's native binary (never the
 * `.cmd` shim, which would put prompt text through cmd.exe), then PATH. WindowsApps aliases
 * exist but can't be launched, so they're skipped. On macOS the ChatGPT app's bundled runtime and
 * Codex.app come first (untested on a Mac). Launcher symlinks are kept as found, because version
 * managers dispatch by the invoked name. quirk: CODEX-030
 */
export function codexCandidates(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homeDir: string,
): Candidate[] {
  const win = platform === "win32";
  const p = win ? win32 : posix;
  const out: Candidate[] = [];
  const override = envValue(env, "MYTHRA_CODE_CODEX_PATH");
  if (override) out.push({ path: override, source: "override" });
  if (win) {
    const installDir = envValue(env, "CODEX_INSTALL_DIR");
    if (installDir) {
      out.push({ path: p.join(installDir, "bin", "codex.exe"), source: "official" });
      out.push({ path: p.join(installDir, "codex.exe"), source: "official" });
    }
    const local = envValue(env, "LOCALAPPDATA") ?? p.join(homeDir, "AppData", "Local");
    out.push({
      path: p.join(local, "Programs", "OpenAI", "Codex", "bin", "codex.exe"),
      source: "official",
    });
    const appData = envValue(env, "APPDATA") ?? p.join(homeDir, "AppData", "Roaming");
    const pkg = p.join(
      appData,
      "npm",
      "node_modules",
      "@openai",
      "codex",
      "node_modules",
      "@openai",
    );
    for (const [arch, triple] of [
      ["x64", "x86_64-pc-windows-msvc"],
      ["arm64", "aarch64-pc-windows-msvc"],
    ] as const) {
      for (const dir of ["bin", "codex"]) {
        out.push({
          path: p.join(pkg, `codex-win32-${arch}`, "vendor", triple, dir, "codex.exe"),
          source: "npm",
        });
      }
    }
  } else {
    if (platform === "darwin") {
      for (const root of ["/Applications", p.join(homeDir, "Applications")]) {
        out.push({
          path: p.join(root, "ChatGPT.app", "Contents", "Resources", "codex"),
          source: "macApp",
        });
        const inside = ["codex-cli", "CodexCLI.app", "Contents", "MacOS", "codex"];
        out.push({
          path: p.join(root, "ChatGPT.app", "Contents", "Resources", ...inside),
          source: "macApp",
        });
        out.push({
          path: p.join(root, "Codex.app", "Contents", "Resources", "codex"),
          source: "macApp",
        });
      }
      out.push({ path: "/opt/homebrew/bin/codex", source: "known" });
    }
    out.push({ path: "/usr/local/bin/codex", source: "known" });
    out.push({ path: p.join(homeDir, ".local", "bin", "codex"), source: "known" });
    out.push({ path: p.join(homeDir, ".npm-global", "bin", "codex"), source: "known" });
  }
  const path = envValue(env, "PATH") ?? "";
  for (const dir of path.split(win ? ";" : ":")) {
    if (dir.trim() === "" || /[\\/]WindowsApps[\\/]?$/i.test(dir)) continue;
    out.push({ path: p.join(dir.trim(), win ? "codex.exe" : "codex"), source: "path" });
  }
  const seen = new Set<string>();
  return out.filter((c) => {
    const k = win ? c.path.toLowerCase() : c.path;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * A file's identity: volume + file index (dev + inode) plus size and mtime. The path alone isn't
 * the binary: installers retarget links and replace files in place. quirk: CODEX-029
 */
export function fileIdentity(path: string): string | null {
  try {
    const s = statSync(path, { bigint: true });
    if (!s.isFile()) return null;
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}`;
  } catch {
    return null;
  }
}

function parseVersion(text: string): string | null {
  return text.match(/(\d+\.\d+\.\d+(?:-[\w.]+)?)/)?.[1] ?? null;
}

/** `a < b` for dotted versions (pre-release suffixes ignored). */
export function versionLess(a: string, b: string): boolean {
  const pa = a.split("-")[0]?.split(".").map(Number) ?? [];
  const pb = b.split("-")[0]?.split(".").map(Number) ?? [];
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

export interface ProbeContext {
  launcher: ProcessLauncher;
  env: Readonly<Record<string, string | undefined>>;
  homeDir: string;
  timeoutMs?: number;
}

/** Runs `--version` with a deadline (3 s). Null if it doesn't run or prints no version. */
async function runVersion(path: string, ctx: ProbeContext): Promise<string | null> {
  let proc: ReturnType<ProcessLauncher["spawn"]>;
  try {
    proc = ctx.launcher.spawn({
      command: path,
      args: ["--version"],
      cwd: ctx.homeDir,
      env: buildProviderEnv({ parent: ctx.env }),
      drainMs: 200,
    });
  } catch {
    return null;
  }
  let text = "";
  const read = (async () => {
    for await (const line of proc.lines) text += `${line}\n`;
    const exit = await proc.exited;
    return exit.spawnError ? null : parseVersion(text);
  })();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((r) => {
    timer = setTimeout(() => {
      proc.kill();
      r(null);
    }, ctx.timeoutMs ?? 3_000);
  });
  try {
    return await Promise.race([read, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probes a candidate, reading its identity before and after: if the file changed during the probe
 * the version may belong to the old file, so it's probed once more. quirk: CODEX-029
 */
export async function probe(
  path: string,
  ctx: ProbeContext,
): Promise<{ version: string; identity: string } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = fileIdentity(path);
    if (before === null) return null;
    const version = await runVersion(path, ctx);
    if (version === null) return null;
    if (fileIdentity(path) === before) return { version, identity: before };
  }
  return null;
}

/**
 * The first candidate that runs. If the official install is present but won't start, discovery
 * stops with an error instead of falling back to an older copy. quirk: CODEX-030
 */
export async function findCodex(
  ctx: ProbeContext & { platform: NodeJS.Platform },
): Promise<FoundCodex | { error: string } | null> {
  for (const c of codexCandidates(ctx.env, ctx.platform, ctx.homeDir)) {
    if (!existsSync(c.path)) continue;
    const found = await probe(c.path, ctx);
    if (found) return { path: c.path, source: c.source, ...found };
    if (c.source === "official" || c.source === "override") {
      return { error: `Codex at ${c.path} is installed but didn't start (\`--version\` failed).` };
    }
  }
  return null;
}
