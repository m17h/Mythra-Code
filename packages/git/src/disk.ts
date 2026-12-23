// A checkout folder on disk: its size, for "freed bytes" and the disk budget (M4.6), and its removal;
// and what Mythra's snapshots take in a repository. A count is bounded: a worktree with a huge
// node_modules is counted until the entry or time budget runs out, and the answer says so. Links
// (symlinks, and junctions, which Node reports as links on Windows) are never followed, to count or
// to delete.
import { lstat, readdir, readFile, rm, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import { GitError, isGitError } from "./errors.ts";
import { normalizePath } from "./paths.ts";
import { CHECKOUT_TIMEOUT_MS, type Git } from "./run.ts";
import { SNAPSHOT_REF_PREFIX } from "./snapshots.ts";

export interface FolderBytes {
  /**
   * What removing the folder frees. A file with another hard link isn't counted: pnpm links every
   * package from its store, so most of a node_modules is there whether the folder is or not.
   */
  bytes: number;
  /** False when the walk stopped at a budget: `bytes` is then a lower bound. */
  complete: boolean;
}

export interface FolderBytesOptions {
  maxEntries?: number;
  deadlineMs?: number;
  /** Stops the walk, as a budget does. */
  signal?: AbortSignal | undefined;
}

/**
 * Deletes a folder and everything in it; gone already is fine. A link in it goes as a link, and what
 * it leads to stays. What some program still has open is retried for a moment, then this throws and
 * what's left can be deleted later.
 * quirk: GIT-031 (`git worktree remove` deletes the files a junction leads to)
 */
export async function deleteFolder(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code ?? "";
    const why = ["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(code)
      ? `A program still uses ${(cause as NodeJS.ErrnoException).path ?? "something in it"}. Close it, then try again.`
      : String(cause instanceof Error ? cause.message : cause);
    throw new GitError("git-failed", `Couldn't delete ${dir}. ${why}`, { cause });
  }
}

/**
 * Deletes a linked worktree's folder, or leaves it a worktree. Its `.git` file goes last. When something
 * in the folder can't be deleted, the tracked files that already were come back from the index: half
 * gone and without `.git`, no later try could tell it was Mythra's, and the rest would stay for good.
 * quirk: PLATFORM-061
 */
export async function deleteWorktreeFolder(git: Git, dir: string): Promise<void> {
  const dotGit = path.join(dir, ".git");
  const link = await readFile(dotGit).catch(() => null);
  if (!link) return deleteFolder(dir);
  try {
    for (const name of await readdir(dir)) {
      if (name !== ".git") await deleteFolder(path.join(dir, name));
    }
    await deleteFolder(dir);
  } catch (err) {
    await writeFile(dotGit, link, { flag: "wx" }).catch(() => {});
    await git
      .run(["checkout-index", "-a", "-q"], { cwd: dir, timeoutMs: CHECKOUT_TIMEOUT_MS })
      .catch(() => {}); // It exits with an error when a file is still there, which is fine.
    throw err;
  }
}

/** One entry at a time, off the event loop, so a big folder never holds up the engine. */
export async function folderBytes(dir: string, o: FolderBytesOptions = {}): Promise<FolderBytes> {
  const maxEntries = o.maxEntries ?? 200_000;
  const deadline = Date.now() + (o.deadlineMs ?? 5_000);
  let bytes = 0;
  let entries = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const stop = entries >= maxEntries || Date.now() > deadline || o.signal?.aborted;
    if (stop) return { bytes, complete: false };
    const current = stack.pop() as string;
    const names = await readdir(current).catch(() => [] as string[]);
    for (const name of names) {
      entries++;
      const full = path.join(current, name);
      const st = await lstat(full).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) stack.push(full);
      else if (st.nlink <= 1) bytes += st.size;
    }
  }
  return { bytes, complete: true };
}

/** Free space on the drive a folder is on, or would be; null when the system doesn't say. */
export async function freeBytes(dir: string): Promise<number | null> {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    const s = await statfs(at).catch(() => null);
    if (s) return s.bavail * s.bsize;
    if (path.dirname(at) === at) return null;
  }
}

/**
 * What one owner's snapshots take in a repository: the objects only they reach, not the branches,
 * tags and remotes. Null when Git can't say (`--disk-usage` needs Git 2.31, or the folder is gone).
 */
export async function snapshotBytes(
  git: Git,
  repo: string,
  o: { scopePrefix: string; timeoutMs?: number; signal?: AbortSignal | undefined },
): Promise<number | null> {
  const mine = `--glob=${SNAPSHOT_REF_PREFIX}${o.scopePrefix}*`;
  const others = ["--not", "--branches", "--tags", "--remotes"];
  try {
    // "Aggressive" leaves out what's on any branch's tip. Plain `--objects` leaves out only the
    // snapshot's own parents, so a file committed since would still count as Mythra's.
    const args = ["rev-list", "--objects-edge-aggressive", "--disk-usage", mine, ...others];
    const out = await git.text(args, {
      cwd: normalizePath(repo),
      timeoutMs: o.timeoutMs ?? 60_000,
      ...(o.signal ? { signal: o.signal } : {}),
    });
    // The commits it compared with come first, one "-<id>" a line; the total is the last line.
    const bytes = Number.parseInt(out.slice(out.lastIndexOf("\n") + 1), 10);
    return Number.isFinite(bytes) ? bytes : null;
  } catch (err) {
    if (isGitError(err)) return null;
    throw err;
  }
}
