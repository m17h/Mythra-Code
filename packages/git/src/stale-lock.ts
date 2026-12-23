// Taking away an `index.lock` that a Git command left behind when it was stopped. Git never does that
// itself: until the file goes, every command that writes the index fails there. The user asks for it, and
// it stays while a Git command may still be the one that made it.
import type { Stats } from "node:fs";
import { lstat, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { type GitProcess, gitProcesses, worksIn } from "./git-processes.ts";
import { samePath } from "./paths.ts";
import { locateRepo } from "./repo.ts";
import type { Git } from "./run.ts";

/** A lock written this lately is left alone: whoever made it may just not be listed yet. */
const FRESH_MS = 5_000;
/** `ps` gives a start to the second. */
const START_SLACK_MS = 2_000;

export type LockRemoval =
  | { as: "removed" }
  /** It went by itself. */
  | { as: "gone" }
  | { as: "fresh" }
  /** `sure`: that command works in this repository. Otherwise it's older than the lock and may. */
  | { as: "inUse"; pid: number; sure: boolean }
  /** A program has the file open, or it isn't the user's to delete. */
  | { as: "held" }
  /** The system wouldn't list its programs, so nobody knows. */
  | { as: "unknown" }
  /** Not an index lock of this repository. */
  | { as: "notALock" };

export interface LockOptions {
  processes?: () => Promise<GitProcess[]>;
  now?: number;
}

/** The checkout folder and Git folders `lock` belongs to in the repository at `repo`, or null. */
async function foldersOf(git: Git, repo: string, lock: string): Promise<string[] | null> {
  if (!path.isAbsolute(lock) || path.basename(lock) !== "index.lock") return null;
  const { root, commonDir } = await locateRepo(git, repo);
  const dir = path.dirname(lock);
  if (samePath(dir, commonDir)) {
    // The main checkout's; `repo` may be another one of the repository.
    const main = path.basename(commonDir) === ".git" ? [path.dirname(commonDir)] : [];
    return [root, commonDir, ...main];
  }
  if (!samePath(path.dirname(dir), path.join(commonDir, "worktrees"))) return null;
  const dotGit = (await readFile(path.join(dir, "gitdir"), "utf8").catch(() => "")).trim();
  return [root, commonDir, ...(dotGit ? [path.dirname(path.resolve(dir, dotGit))] : [])];
}

const sameFile = (a: Stats, b: Stats) =>
  a.ino === b.ino && a.mtimeMs === b.mtimeMs && a.size === b.size;

/**
 * Removes `lock`, an index lock of the repository at `repo`, unless a Git command may still hold it.
 * quirk: PLATFORM-063
 */
export async function removeStaleLock(
  git: Git,
  repo: string,
  lock: string,
  o: LockOptions = {},
): Promise<LockRemoval> {
  const folders = await foldersOf(git, repo, lock);
  if (!folders) return { as: "notALock" };
  const look = () =>
    lstat(lock).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
  const seen = await look();
  if (!seen) return { as: "gone" };
  if (!seen.isFile()) return { as: "notALock" };
  if ((o.now ?? Date.now()) - seen.mtimeMs < FRESH_MS) return { as: "fresh" };

  const running = await (o.processes ?? gitProcesses)().catch(() => null);
  if (!running) return { as: "unknown" };
  for (const p of running) {
    // Git's file watcher runs for as long as the computer does, and never writes the index.
    if (/\bfsmonitor--daemon\b/.test(p.command)) continue;
    const where = await worksIn(p, folders);
    // quirk: PLATFORM-064
    // One that started after the lock was written can't have made it.
    const older = p.startedAt === null || p.startedAt <= seen.mtimeMs + START_SLACK_MS;
    if (where === "here" || (where === "unknown" && older)) {
      return { as: "inUse", pid: p.pid, sure: where === "here" };
    }
  }
  // Another command may have made its own meanwhile.
  const now = await look();
  if (!now) return { as: "gone" };
  if (!sameFile(seen, now)) return { as: "fresh" };
  try {
    await rm(lock);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { as: "gone" };
    if (code === "EBUSY" || code === "EPERM" || code === "EACCES") return { as: "held" };
    throw e;
  }
  return { as: "removed" };
}
