// Disk use of a checkout folder, for "freed bytes" and the disk budget. Bounded: a worktree with a
// huge node_modules is counted until the entry or time budget runs out, and the answer says so.
// Links (symlinks, and junctions, which Node reports as links on Windows) are never followed.
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

export interface FolderBytes {
  bytes: number;
  /** False when the walk stopped at a budget: `bytes` is then a lower bound. */
  complete: boolean;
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
