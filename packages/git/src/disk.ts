// A checkout folder on disk: its size, for "freed bytes" and the disk budget, and its removal. The
// count is bounded: a worktree with a huge node_modules is counted until the entry or time budget
// runs out, and the answer says so. Links (symlinks, and junctions, which Node reports as links on
// Windows) are never followed, to count or to delete.
import { lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { GitError } from "./errors.ts";

export interface FolderBytes {
  bytes: number;
  /** False when the walk stopped at a budget: `bytes` is then a lower bound. */
  complete: boolean;
}

/**
 * Deletes a folder and everything in it; gone already is fine. A link in it goes as a link, and what
 * it leads to stays. A file some program still has open is retried for a moment, then this throws
 * and what's left can be deleted later.
 * quirk: GIT-031 (`git worktree remove` deletes the files a junction leads to)
 */
export async function deleteFolder(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (cause) {
    const why = cause instanceof Error ? cause.message : String(cause);
    throw new GitError("git-failed", `Couldn't delete ${dir}: ${why}`, { cause });
  }
}

export async function folderBytes(
  dir: string,
  o: { maxEntries?: number; deadlineMs?: number } = {},
): Promise<FolderBytes> {
  const maxEntries = o.maxEntries ?? 200_000;
  const deadline = Date.now() + (o.deadlineMs ?? 5_000);
  let bytes = 0;
  let entries = 0;
  const stack = [dir];
  while (stack.length > 0) {
    if (entries >= maxEntries || Date.now() > deadline) return { bytes, complete: false };
    const current = stack.pop() as string;
    const names = await readdir(current).catch(() => [] as string[]);
    for (const name of names) {
      entries++;
      const full = path.join(current, name);
      const st = await lstat(full).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) stack.push(full);
      else bytes += st.size;
    }
  }
  return { bytes, complete: true };
}
