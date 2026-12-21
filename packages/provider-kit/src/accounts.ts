// More than one sign-in per provider (M3.38, decisions/0013): what an adapter offers so the engine
// can run a sign-in from a folder only Mythra uses, and the file helpers that build that folder.
// The user's own folder (`~/.claude`, `~/.codex`) is only ever read: these helpers copy from it or
// link to it, and never write, rename or delete anything in it. A credential is never copied.
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

export interface AccountSupport {
  /** The variable that points the provider at a config folder: `CLAUDE_CONFIG_DIR`, `CODEX_HOME`. */
  readonly homeEnv: string;
  /** The user's own folder, as their terminal sees it: the variable when set, else the default. */
  mainHome(env: Readonly<Record<string, string | undefined>>, homeDir: string): string;
  /**
   * Creates or refreshes an extra account's folder: what it shares with the user's own folder,
   * copied or linked read-only. Never copies a credential and never writes the user's folder.
   */
  prepare(home: string, mainHome: string): void;
  /**
   * The provider's own sign-in for an account's folder, run in a terminal with `homeEnv` set to
   * it. Subscription sign-in only: never an API-key login.
   */
  signIn(binaryPath: string): { file: string; args: string[] };
  /**
   * Copies a session's own record from one account's folder to another's, so it resumes there.
   * False: there was nothing to copy. Absent: the provider can't carry a session between sign-ins,
   * and the engine starts the other account's session from a briefing instead.
   */
  carry?(sessionId: string, fromHome: string, toHome: string): boolean;
  /** Stops the idle processes that hold `home` open, before its folder is deleted. */
  release?(home: string): Promise<void>;
}

/** `name=size:mtime` of each shared file when it was last copied, so a refresh copies only news. */
const STAMPS = ".mythra-shared.json";

function readStamps(home: string): Record<string, string> {
  try {
    return JSON.parse(readFileSync(join(home, STAMPS), "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

const stampOf = (path: string) => {
  const s = statSync(path);
  return `${s.size}:${Math.trunc(s.mtimeMs)}`;
};

/**
 * Copies `names` (files) from the user's folder into the account's, each again only when the
 * user's copy changed since the last time; the account's own edits otherwise stand. A file the
 * user doesn't have is left alone. Returns the names copied.
 */
export function shareFiles(mainHome: string, home: string, names: readonly string[]): string[] {
  const stamps = readStamps(home);
  const copied: string[] = [];
  for (const name of names) {
    const src = join(mainHome, name);
    if (!isFile(src)) continue;
    const stamp = stampOf(src);
    const dst = join(home, name);
    if (stamps[name] === stamp && existsSync(dst)) continue;
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    stamps[name] = stamp;
    copied.push(name);
  }
  if (copied.length) writeFileSync(join(home, STAMPS), `${JSON.stringify(stamps, null, 2)}\n`);
  return copied;
}

/** Every file under `dir` (relative, `/`-separated), links not followed. */
export function filesUnder(dir: string, prefix = ""): string[] {
  if (!isDir(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...filesUnder(join(dir, e.name), rel));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

/**
 * Links `link` to the user's folder `target` (a junction on Windows, which needs no privilege; a
 * symlink elsewhere). A link that points elsewhere is replaced; a real file or folder in its place
 * is the account's own and is kept. No target: nothing.
 */
export function shareFolder(target: string, link: string): void {
  if (!isDir(target)) return;
  const st = lstatOrNull(link);
  if (st?.isSymbolicLink()) {
    if (sameTarget(link, target)) return;
    unlinkSync(link);
  } else if (st) {
    return;
  }
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}

/** One link per entry of the user's `target` folder, except `skip` (a folder the provider fills). */
export function shareEntries(target: string, dir: string, skip: readonly string[] = []): void {
  if (!isDir(target)) return;
  mkdirSync(dir, { recursive: true });
  const wanted = new Set<string>();
  for (const e of readdirSync(target, { withFileTypes: true })) {
    if (!e.isDirectory() || skip.includes(e.name)) continue;
    wanted.add(e.name);
    shareFolder(join(target, e.name), join(dir, e.name));
  }
  // A link to an entry the user removed goes too; the account's own entries stay.
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (!wanted.has(e.name) && lstatOrNull(path)?.isSymbolicLink()) unlinkSync(path);
  }
}

/**
 * Deletes an extra account's folder and nothing else: it must lie strictly inside `root`, and a
 * link inside it is removed as a link, never followed, so the user's folders it shares survive.
 */
export function removeAccountFolder(root: string, home: string): void {
  const base = resolve(root);
  const target = resolve(home);
  const rel = relative(base, target);
  if (!rel || rel.startsWith("..") || rel.includes(`..${sep}`) || resolve(base, rel) !== target) {
    throw new Error("an account folder must lie inside the accounts folder");
  }
  const st = lstatOrNull(target);
  if (!st) return;
  if (st.isSymbolicLink()) {
    unlinkSync(target);
    return;
  }
  removeTree(target);
}

function removeTree(dir: string): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    const st = lstatSync(path);
    if (st.isSymbolicLink()) unlinkSync(path);
    else if (st.isDirectory()) removeTree(path);
    else unlinkSync(path);
  }
  rmdirSync(dir);
}

function sameTarget(link: string, target: string): boolean {
  try {
    return realpathSync(link) === realpathSync(target);
  } catch {
    try {
      return resolve(readlinkSync(link)) === resolve(target);
    } catch {
      return false;
    }
  }
}

function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
