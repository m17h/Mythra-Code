// The engine's one platform module for host actions: which program opens a web link, a file in the
// user's editor or the OS default app, or shows it in the file manager. Each answer is a program and
// its arguments; nothing goes through a shell, and only Explorer gets a command line built here. It follows the desktop shell's open-in
// (apps/desktop/src-tauri/src/open.rs): the same editors in the same order, the same URL rules.
import { spawn } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";

/** A program and its arguments, each passed to it as one argument. */
export interface Launch {
  file: string;
  args: string[];
  /** Windows: the arguments are the command line as it stands, already quoted. */
  verbatim?: true;
}

/** Starts a program and doesn't wait for it. Tests pass a fake. */
export type Launcher = (launch: Launch) => Promise<void>;

export interface HostPlatform {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
}

export const hostPlatform = (): HostPlatform => ({ platform: process.platform, env: process.env });

/**
 * Detached, no shell, no stdio: the program outlives the engine and never sees its pipes. A GUI
 * window isn't hidden (`windowsHide` would pass SW_HIDE to the editor's first window).
 */
export const nodeLauncher: Launcher = (l) =>
  new Promise((resolve, reject) => {
    const child = spawn(l.file, l.args, {
      shell: false,
      detached: true,
      stdio: "ignore",
      windowsHide: false,
      windowsVerbatimArguments: l.verbatim === true,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });

/**
 * Why a URL can't open, or null. Plain http(s) only, with nothing that could be read as a switch
 * or split it into two arguments: no whitespace, quotes or control characters.
 */
export function urlProblem(url: string): string | null {
  const scheme = /^https?:\/\//i.test(url);
  const clean = !/[\s"<>`\p{Cc}]/u.test(url);
  const host = url.split("://")[1] ?? "";
  return scheme && clean && url.length <= 2048 && host !== ""
    ? null
    : "only plain http and https links open";
}

function systemRoot(p: HostPlatform): string {
  return p.env.SystemRoot ?? p.env.SYSTEMROOT ?? "C:\\Windows";
}

export function urlLaunch(url: string, p: HostPlatform): Launch {
  if (p.platform === "win32") {
    // The URL protocol handler opens the default browser; explorer.exe would read a comma in the
    // URL as a switch separator.
    return {
      file: path.win32.join(systemRoot(p), "System32", "rundll32.exe"),
      args: ["url.dll,FileProtocolHandler", url],
    };
  }
  return { file: p.platform === "darwin" ? "/usr/bin/open" : "xdg-open", args: [url] };
}

/** How an editor's command line takes a position. */
type Goto = "flag" | "suffix" | "none";

/** Looked for on PATH, in this order, after `settings.editor.command`. */
const EDITORS: readonly (readonly [string, Goto])[] = [
  ["code", "flag"],
  ["cursor", "flag"],
  ["windsurf", "flag"],
  ["codium", "flag"],
  ["zed", "suffix"],
  ["subl", "suffix"],
];

function gotoFor(command: string): Goto {
  const stem = path.parse(command.replaceAll("\\", "/")).name.toLowerCase();
  return EDITORS.find(([n]) => n === stem)?.[1] ?? "none";
}

const isFile = (p: string) =>
  lstat(p).then(
    (s) => !s.isDirectory(),
    () => false,
  );

/** Where a Mac editor's own app keeps its command, which most people never put on PATH. */
const IN_APP: Readonly<Record<string, string>> = {
  code: "Visual Studio Code.app/Contents/Resources/app/bin/code",
  cursor: "Cursor.app/Contents/Resources/app/bin/cursor",
  windsurf: "Windsurf.app/Contents/Resources/app/bin/windsurf",
  codium: "VSCodium.app/Contents/Resources/app/bin/codium",
  zed: "Zed.app/Contents/MacOS/cli",
  subl: "Sublime Text.app/Contents/SharedSupport/bin/subl",
};

/** A program on PATH (with .exe/.cmd/.bat on Windows), or an absolute path to one. */
async function which(name: string, p: HostPlatform): Promise<string | null> {
  const lib = p.platform === "win32" ? path.win32 : path.posix;
  if (lib.isAbsolute(name)) return (await isFile(name)) ? name : null;
  if (/[\\/]/.test(name)) return null;
  const exts = p.platform === "win32" && !lib.extname(name) ? [".exe", ".cmd", ".bat"] : [""];
  const dirs = (p.env.PATH ?? p.env.Path ?? "").split(lib.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = lib.join(dir, `${name}${ext}`);
      if (await isFile(candidate)) return candidate;
    }
  }
  const inApp = p.platform === "darwin" ? IN_APP[name] : undefined;
  for (const root of ["/Applications", path.posix.join(p.env.HOME ?? "/", "Applications")]) {
    if (inApp && (await isFile(path.posix.join(root, inApp)))) return path.posix.join(root, inApp);
  }
  return null;
}

/**
 * The program to start for a file found on PATH. Node can't start a `.cmd` or `.bat` without a
 * shell, so a VS Code-style launcher (`code.cmd`, `cursor.cmd`) is followed to the app it starts
 * (`"%~dp0..\Code.exe"`), which takes the same arguments. Any other script isn't used.
 */
async function runnable(file: string, p: HostPlatform): Promise<string | null> {
  if (p.platform !== "win32" || !/\.(cmd|bat)$/i.test(file)) return file;
  const text = await readFile(file, "utf8").catch(() => "");
  const exe = text.length <= 8192 ? /"%~dp0([^"%\r\n]+?\.exe)"/i.exec(text)?.[1] : undefined;
  if (!exe) return null;
  const target = path.win32.resolve(path.win32.dirname(file), exe);
  return (await isFile(target)) ? target : null;
}

export interface EditorTarget {
  /** Absolute, resolved. */
  path: string;
  dir: boolean;
  line?: number | undefined;
  column?: number | undefined;
}

function editorArgs(t: EditorTarget, goto: Goto): string[] {
  const at = t.dir || !t.line ? null : `${t.path}:${t.line}${t.column ? `:${t.column}` : ""}`;
  if (at && goto === "flag") return ["-g", at];
  if (at && goto === "suffix") return [at];
  return [t.path];
}

/** The user's editor (settings first, then the known ones on PATH), or null when there's none. */
export async function editorLaunch(
  t: EditorTarget,
  configured: string | undefined,
  p: HostPlatform,
): Promise<Launch | null> {
  const own = configured?.trim();
  const candidates = own ? [[own, gotoFor(own)] as const, ...EDITORS] : EDITORS;
  for (const [name, goto] of candidates) {
    const found = await which(name, p);
    const file = found ? await runnable(found, p) : null;
    if (file) return { file, args: editorArgs(t, goto) };
  }
  return null;
}

/** Files the OS would run rather than show; never handed to the default app. */
const RUNS =
  /\.(exe|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|msi|msp|scr|pif|cpl|lnk|url|reg|app|command|tool|sh|zsh|bash|terminal|workflow|action|scpt|scptd|applescript|webloc|inetloc|fileloc|pkg|mpkg|dmg|jar)$/i;

/**
 * Explorer reads its own command line: it splits a bare path at a comma, and `/select,` must stand
 * outside the quotes. So the path is quoted here; a Windows path can't hold a quote.
 */
function explorer(target: string, p: HostPlatform, select = false): Launch {
  return {
    file: path.win32.join(systemRoot(p), "explorer.exe"),
    args: [`${select ? "/select," : ""}"${target}"`],
    verbatim: true,
  };
}

/** The file selected in its folder, or the folder itself, in the file manager. Never runs a file. */
export function revealLaunch(t: { path: string; dir: boolean }, p: HostPlatform): Launch {
  if (p.platform === "win32") return explorer(t.path, p, !t.dir);
  if (p.platform === "darwin") {
    // A folder with an extension can be an app or another bundle, which `open` would start.
    const opens = t.dir && path.posix.extname(t.path) === "";
    return { file: "/usr/bin/open", args: opens ? [t.path] : ["-R", t.path] };
  }
  return { file: "xdg-open", args: [t.dir ? t.path : path.posix.dirname(t.path)] };
}

/** The OS's own association for the file or folder, or null for one it would run. */
export function defaultLaunch(t: EditorTarget, p: HostPlatform): Launch | null {
  if (!t.dir && RUNS.test(t.path)) return null;
  if (p.platform === "win32") return explorer(t.path, p);
  // `open` runs a program that has no extension in Terminal; `-t` shows it in the text editor.
  if (p.platform === "darwin" && !t.dir && path.posix.extname(t.path) === "") {
    return { file: "/usr/bin/open", args: ["-t", t.path] };
  }
  return { file: p.platform === "darwin" ? "/usr/bin/open" : "xdg-open", args: [t.path] };
}
