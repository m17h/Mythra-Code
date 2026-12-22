// Updating the program a provider runs on (Settings › Updates): what an adapter says about the
// user's own install, and what the ways of installing have in common (npm, Homebrew, WinGet). An
// adapter only describes the update; the engine runs it, as a child it owns. Looking changes nothing:
// files are read, `--version` runs, and the newest version is one GET.
import { accessSync, constants, realpathSync } from "node:fs";
import { dirname, posix, win32 } from "node:path";
import type { InstalledProgram } from "./adapter.ts";

/** The file behind links and junctions; the path itself when that can't be read. */
export function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/** A path to compare: forward slashes, and lower case on Windows. */
export function pathForMatch(path: string, platform: NodeJS.Platform): string {
  const p = path.replaceAll("\\", "/");
  return platform === "win32" ? p.toLowerCase() : p;
}

/**
 * The npm prefix `pkg` is installed under globally, from the real path of its program. Null when
 * something else put it there (pnpm, Bun, Volta) or it's a project's own copy.
 */
export function npmGlobalPrefix(
  real: string,
  pkg: string,
  platform: NodeJS.Platform,
): string | null {
  const at = pathForMatch(real, platform).indexOf(`/node_modules/${pkg}/`);
  if (at < 0) return null;
  const root = real.slice(0, at);
  if (/[\\/](?:\.pnpm|pnpm|\.bun|\.volta|volta)(?:[\\/]|$)/i.test(root)) return null;
  // A global package is in `<prefix>/lib/node_modules`, on Windows in `<prefix>\node_modules`.
  if (platform === "win32") return root;
  return root.endsWith("/lib") ? root.slice(0, -4) || "/" : null;
}

/** Whether changing `dir` takes administrator rights Mythra doesn't have and never asks for. */
export function needsAdmin(
  dir: string,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): boolean {
  if (platform === "win32") {
    // Node can't read an ACL, but every folder under Program Files is an administrator's.
    const lower = `${win32.normalize(dir).toLowerCase()}\\`;
    return Object.entries(env).some(
      ([k, v]) =>
        /^program(files(\(x86\))?|w6432)$/i.test(k) &&
        !!v &&
        lower.startsWith(`${win32.normalize(v).toLowerCase()}\\`),
    );
  }
  for (let d = dir; ; d = dirname(d)) {
    try {
      accessSync(d, constants.W_OK);
      return false;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT" || d === dirname(d)) return true;
    }
  }
}

/** The parts of an `InstalledProgram` that depend only on how it was installed. */
export type InstallMethod = Pick<
  InstalledProgram,
  "method" | "run" | "command" | "note" | "sideBySide" | "latest"
>;

export interface MethodContext {
  /** The program's real path. */
  real: string;
  platform: NodeJS.Platform;
  /** The engine's environment, to look things up in. */
  parent: Readonly<Record<string, string | undefined>>;
  /** The update's own environment, already scrubbed. */
  env: Record<string, string>;
  homeDir: string;
}

const byHand = (command: string) =>
  `This one needs administrator rights, which Mythra never asks for. Run ${command} yourself.`;

/**
 * A global npm install, updated by npm itself. The prefix goes in the environment, so npm changes
 * the copy that runs and not another one's folder. quirk: PLATFORM-046
 */
export function npmMethod(o: MethodContext, pkg: string, tag = "latest"): InstallMethod | null {
  const prefix = npmGlobalPrefix(o.real, pkg, o.platform);
  if (prefix === null) return null;
  const line = `npm install -g ${pkg}@${tag}`;
  const win = o.platform === "win32";
  const modules = win
    ? win32.join(prefix, "node_modules")
    : posix.join(prefix, "lib", "node_modules");
  const admin = needsAdmin(modules, o.parent, o.platform);
  const command = admin && !win ? `sudo ${line}` : line;
  const env = {
    ...o.env,
    npm_config_prefix: prefix,
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    // npm 12 runs a package's install script only when it's named.
    npm_config_allow_scripts: pkg,
  };
  return {
    method: "npm",
    run: admin ? null : { command: { kind: "shell", line }, env, cwd: o.homeDir },
    command,
    note: admin ? byHand(win ? `${line} in a terminal opened as administrator` : command) : null,
    sideBySide: false,
    latest: (get) => npmLatest(get, pkg, tag),
  };
}

/** A Homebrew cask, updated by `brew`. */
export function brewMethod(o: MethodContext, casks: readonly string[]): InstallMethod | null {
  const name = /\/Caskroom\/([^/]+)\//.exec(o.real)?.[1];
  if (!name || !casks.includes(name)) return null;
  const line = `brew upgrade --cask ${name}`;
  return {
    method: "Homebrew",
    run: { command: { kind: "shell", line }, env: o.env, cwd: o.homeDir },
    command: line,
    note: null,
    sideBySide: false,
    latest: (get) => brewLatest(get, name),
  };
}

/** A WinGet package, updated by `winget`. The newest version is the maker's; WinGet's may trail it. */
export function wingetMethod(
  o: MethodContext,
  id: string,
  latest: InstalledProgram["latest"],
): InstallMethod | null {
  if (!pathForMatch(o.real, o.platform).includes("/winget/")) return null;
  const line = `winget upgrade --id ${id} --exact`;
  const admin = needsAdmin(win32.dirname(o.real), o.parent, o.platform);
  return {
    method: "WinGet",
    run: admin
      ? null
      : {
          command: { kind: "shell", line: `${line} --disable-interactivity` },
          env: o.env,
          cwd: o.homeDir,
        },
    command: line,
    note: admin ? byHand(`${line} in a terminal opened as administrator`) : null,
    sideBySide: false,
    latest,
  };
}

// ── The newest version ──────────────────────────────────────────────────────────────────────────

const ANSWER_MS = 15_000;

/** One GET, with a time limit and nothing in it about the user. */
async function answer(get: typeof fetch, url: string): Promise<Response> {
  const res = await get(url, {
    headers: { "user-agent": "Mythra-Code" },
    signal: AbortSignal.timeout(ANSWER_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

/** The first `1.2.3` in what a server said. Anything else is no answer. */
export function versionIn(text: unknown): string {
  const v = typeof text === "string" ? /\d+\.\d+\.\d+(?:-[\w.]+)?/.exec(text)?.[0] : undefined;
  if (!v) throw new Error("the answer names no version");
  return v;
}

/** A version from a page that is one, or from `field` of a JSON answer. */
export async function versionAt(get: typeof fetch, url: string, field?: string): Promise<string> {
  const res = await answer(get, url);
  if (!field) return versionIn((await res.text()).trim().slice(0, 100));
  return versionIn(((await res.json()) as Record<string, unknown> | null)?.[field]);
}

const npmLatest = (get: typeof fetch, pkg: string, tag: string) =>
  versionAt(get, `https://registry.npmjs.org/-/package/${pkg}/dist-tags`, tag);

const brewLatest = (get: typeof fetch, cask: string) =>
  versionAt(get, `https://formulae.brew.sh/api/cask/${cask}.json`, "version");

// ── What went wrong ─────────────────────────────────────────────────────────────────────────────

const OFFLINE =
  /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ERR_SOCKET_TIMEOUT)\b|could not resolve host|remote name could not be resolved/i;
const NO_TOOL =
  /'(\w+)' is not recognized as an internal or external command|(?:^|[\s:])(\w+): (?:command )?not found|command not found: (\w+)/m;

/** What npm, Homebrew, WinGet and the shell say when an update can't work. Null: none of it. */
export function explainInstaller(log: string, name: string): string | null {
  const tool = NO_TOOL.exec(log);
  if (tool) return `Mythra couldn't find ${tool[1] ?? tool[2] ?? tool[3]} on this computer.`;
  if (/\b(?:EBUSY|ETXTBSY)\b|being used by another process/i.test(log)) {
    return `${name} is still open somewhere, so its files couldn't be replaced. Close it in every terminal and app, then try again.`;
  }
  // On Windows a running program's files answer EPERM, like a folder the user may not change.
  if (/\bEPERM\b/.test(log)) {
    return `${name}'s files couldn't be replaced. It may still be open in a terminal or another app: close it there, then try again.`;
  }
  if (/\bEACCES\b|permission denied/i.test(log)) {
    return "This account may not change the folder it's installed in.";
  }
  if (/\bENOSPC\b/.test(log)) return "The disk is full.";
  if (OFFLINE.test(log)) return "The download didn't get through. Check your connection.";
  return null;
}

/** `a` is older than `b`, by their numbers; a pre-release counts as its release. */
export function olderVersion(a: string, b: string): boolean {
  const parts = (v: string) => (v.split("-")[0] ?? "").split(".").map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
}
