// A usable PATH for provider processes started from a GUI app: Explorer, the Start menu and the
// dock give a sparse or stale PATH, so Git, npm shims and ~/.cargo/bin go missing for the agent's
// own tools. Order: every inherited entry, then the provider binary's folder, then known places.
// quirk: PLATFORM-005, CLAUDE-058
import { posix, win32 } from "node:path";

export interface GuiPathOptions {
  /** The engine's PATH (`Path` on Windows). */
  inherited: string | undefined;
  platform: NodeJS.Platform;
  /** Values for USERPROFILE/HOME, LOCALAPPDATA, APPDATA, ProgramFiles, ProgramFiles(x86). */
  env: Readonly<Record<string, string | undefined>>;
  homeDir: string;
  /** Folder of the provider executable, so its siblings (node for npm installs) resolve. */
  binaryDir?: string;
}

export function guiPath(o: GuiPathOptions): string {
  const win = o.platform === "win32";
  const p = win ? win32 : posix;
  const sep = win ? ";" : ":";
  const entries: string[] = (o.inherited ?? "").split(sep).filter((e) => e.trim() !== "");
  if (o.binaryDir) entries.push(o.binaryDir);
  const env = (name: string) => envValue(o.env, name, win);

  if (win) {
    const roots = [
      env("ProgramFiles"),
      env("ProgramFiles(x86)"),
      env("LOCALAPPDATA") && p.join(env("LOCALAPPDATA") ?? "", "Programs"),
    ];
    for (const root of roots) {
      if (!root) continue;
      entries.push(p.join(root, "Git", "cmd"), p.join(root, "Git", "bin"));
    }
    const appData = env("APPDATA");
    if (appData) entries.push(p.join(appData, "npm"));
    entries.push(p.join(o.homeDir, ".cargo", "bin"), p.join(o.homeDir, ".local", "bin"));
  } else {
    const h = o.homeDir;
    entries.push(
      p.join(h, ".local", "bin"),
      p.join(h, ".cargo", "bin"),
      p.join(h, ".npm-global", "bin"),
      p.join(h, ".bun", "bin"),
      p.join(h, ".volta", "bin"),
      "/opt/homebrew/bin",
      "/opt/homebrew/sbin",
      "/usr/local/bin",
      "/usr/local/sbin",
      "/opt/local/bin",
      "/opt/local/sbin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    );
  }
  return dedupe(entries, win).join(sep);
}

/** The PATH variable's own name in an env object (`Path` on most Windows machines). */
export function pathKey(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): string {
  if (platform !== "win32") return "PATH";
  return Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "Path";
}

/** A variable's value. Windows doesn't mind how a name is written: `Path` answers for `PATH`. */
export function envValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  anyCase = true,
): string | undefined {
  if (!anyCase) return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

function dedupe(entries: string[], win: boolean): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of entries) {
    const trimmed = e.trim();
    let key = trimmed.replace(/[\\/]+$/, "");
    if (win) key = key.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}
