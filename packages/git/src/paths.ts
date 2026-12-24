import { realpath } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { GitError } from "./errors.ts";

const MAX_LINK_HOPS = 40;
const realpathNative = promisify(realpath.native);

/**
 * The spelling of a path to hand to Git or any other child: verbatim prefixes removed.
 * quirk: PLATFORM-009 (Git can't read `\\?\C:\…` or `\\?\UNC\…`)
 */
export function toChildPath(p: string): string {
  if (p.startsWith("\\\\?\\UNC\\")) return `\\\\${p.slice(8)}`;
  if (/^\\\\\?\\[A-Za-z]:/.test(p)) return p.slice(4);
  return p;
}

/** Git environment variables also want forward slashes (PLATFORM-009). */
export function toGitEnvPath(p: string): string {
  const child = toChildPath(p);
  return process.platform === "win32" ? child.replaceAll("\\", "/") : child;
}

/**
 * True for paths whose mere resolution can make Windows sign in to another host: UNC shares,
 * `//host/x`, device paths and non-drive verbatim paths. Judged from the text alone.
 * quirk: PLATFORM-010
 */
function isNetworkPath(p: string): boolean {
  if (process.platform !== "win32") return false;
  const s = toChildPath(p);
  return /^[\\/]{2}/.test(s);
}

/** Resolve to an absolute path, then normalise it for comparison: drive letter upper-cased. */
export function normalizePath(p: string): string {
  const resolved = toChildPath(path.resolve(toChildPath(p)));
  return /^[a-z]:/.test(resolved) ? resolved[0]?.toUpperCase() + resolved.slice(1) : resolved;
}

/** Same location by spelling (after normalising); case-exact, since folders can be case-sensitive. */
export function samePath(a: string, b: string): boolean {
  return normalizePath(a) === normalizePath(b);
}

function refuseNetwork(p: string, what: string): void {
  if (isNetworkPath(p)) {
    throw new GitError("network-path", `${what} is a network or device path: ${p}`);
  }
}

/**
 * The physical location of a checkout: every symlink and junction resolved. Links are followed one
 * component at a time and each target is checked before it's touched, so a junction pointing at a
 * network share is refused instead of resolved.
 * quirk: PLATFORM-010
 */
export async function resolveRealPath(input: string): Promise<string> {
  const start = normalizePath(input);
  refuseNetwork(start, "Path");
  let { root } = path.parse(start);
  let queue = start
    .slice(root.length)
    .split(/[\\/]+/)
    .filter(Boolean);
  let current = root;
  let hops = 0;
  while (queue.length > 0) {
    const name = queue.shift() as string;
    if (name === ".") continue;
    if (name === "..") {
      current = path.dirname(current);
      continue;
    }
    const next = path.join(current, name);
    const stat = await lstat(next).catch((cause: unknown) => {
      throw new GitError("not-found", `Path doesn't exist: ${next}`, { cause });
    });
    if (!stat.isSymbolicLink()) {
      current = next;
      continue;
    }
    if (++hops > MAX_LINK_HOPS) throw new GitError("invalid", `Too many links under ${input}`);
    const target = toChildPath(await readlink(next));
    refuseNetwork(target, `Link ${next}`);
    const resolved = path.resolve(current, target);
    root = path.parse(resolved).root;
    queue = [
      ...resolved
        .slice(root.length)
        .split(/[\\/]+/)
        .filter(Boolean),
      ...queue,
    ];
    current = root;
  }
  // Every link on the way is checked; the native call now fixes the on-disk case and 8.3 names.
  return normalizePath(await realpathNative(current));
}

/**
 * Whether neither this folder nor any above it has something Git could take for a repository: a `.git`,
 * or the `HEAD` of a bare one. False whenever it can't tell, so Git is asked.
 */
export async function outsideRepo(p: string): Promise<boolean> {
  if (isNetworkPath(p)) return false;
  try {
    // Git looks up from where the folder really is.
    let dir = await realpathNative(p);
    if (isNetworkPath(dir) || !(await lstat(dir)).isDirectory()) return false;
    for (;;) {
      const names = [path.join(dir, ".git"), path.join(dir, "HEAD")];
      if ((await Promise.all(names.map(isMissing))).includes(false)) return false;
      const up = path.dirname(dir);
      if (up === dir) return true;
      dir = up;
    }
  } catch {
    return false;
  }
}

async function isMissing(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT";
  }
}
