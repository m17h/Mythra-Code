// Removes the temp folders of test runs that never got to do it themselves.
import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

/** Nothing else may use this prefix: whatever has it is deleted once it's old. */
export const PREFIX = "mythra-tests-";
/** Holds the process ID of the run the folder belongs to. */
export const MARKER = "run.pid";

/** A run ends within minutes. The rest is for processes that outlived a run that was stopped. */
const LEFT_AFTER_MS = 3 * 60 * 60_000;

/** Deletes the run folders in `parent` that are over three hours old and whose run is gone. */
export async function sweep(parent) {
  for (const name of await readdir(parent).catch(() => [])) {
    if (!name.startsWith(PREFIX)) continue;
    const dir = join(parent, name);
    try {
      // Not `stat`: a link isn't one of ours, wherever it goes. Links inside are removed, not followed.
      const at = await lstat(dir);
      if (!at.isDirectory() || Date.now() - at.mtimeMs < LEFT_AFTER_MS) continue;
      if (await running(join(dir, MARKER))) continue;
      await rm(dir, { recursive: true, force: true });
    } catch {
      // In use, or another run is removing it.
    }
  }
}

/** `vitest --watch` can go on for days. A reused ID only means the folder goes later. */
async function running(marker) {
  const pid = Number(await readFile(marker, "utf8").catch(() => ""));
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
