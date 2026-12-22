// Throwaway folders for what Git needs for a moment and the user's repository must never see: an
// index of Mythra's own (snapshots, Keep, Undo), and the objects a mere hash would leave behind.
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Nothing here is used for longer, not even by a Git command that outlived its engine. */
const LEFT_AFTER_MS = 24 * 60 * 60_000;

/** Whether this process has looked for what others left: once, with its first folder. */
let swept = false;

/** Runs `task` with a folder of its own, which is gone when this settles. */
export async function withScratch<T>(task: (dir: string) => Promise<T>): Promise<T> {
  // One parent for all, as the temp folder itself can hold tens of thousands of others.
  const parent = path.join(os.tmpdir(), "mythra-scratch");
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(path.join(parent, "git-"));
  try {
    if (!swept) {
      swept = true;
      const { mtimeMs } = await stat(dir);
      void sweep(parent, mtimeMs - LEFT_AFTER_MS).catch(() => {});
    }
    return await task(dir);
  } finally {
    // The indexes and any `.lock` beside them.
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Removes the folders of engines that died while using them: those not touched since `then`. */
async function sweep(parent: string, then: number): Promise<void> {
  for (const name of await readdir(parent)) {
    const dir = path.join(parent, name);
    const at = await stat(dir).then(
      (s) => s.mtimeMs,
      () => then,
    );
    if (at < then) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
