// A chat's own folder, counted and deleted for bulk cleanup (protocol.md §5.3b). Links inside it (a
// symlink or a Windows junction an agent made to some other folder) are removed as links first and
// never followed, so nothing outside the chat's folder is touched.
import type { Dirent } from "node:fs";
import { chmod, lstat, readdir, rm, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";

const code = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code;

async function entries(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (code(err) === "ENOENT" || code(err) === "ENOTDIR") return [];
    throw err;
  }
}

/** Files in `dir`, links counted as files and not followed, up to `cap`; 0 when it's missing. */
export async function countFiles(dir: string, cap = 10_000): Promise<number> {
  let n = 0;
  const walk = async (d: string): Promise<void> => {
    for (const e of await entries(d)) {
      if (n >= cap) return;
      if (e.isDirectory()) await walk(join(d, e.name));
      else n += 1;
    }
  };
  await walk(dir);
  return n;
}

/** Removes a link itself (a directory link on Windows needs rmdir), never what it points to. */
async function removeLink(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (err) {
    if (code(err) !== "EPERM" && code(err) !== "EISDIR") throw err;
    await rmdir(path);
  }
}

async function removeLinksIn(dir: string): Promise<void> {
  for (const e of await entries(dir)) {
    const path = join(dir, e.name);
    if (e.isSymbolicLink()) await removeLink(path);
    else if (e.isDirectory()) await removeLinksIn(path);
    else if (process.platform === "win32") {
      // A read-only file (Git's objects, say) can't be deleted on Windows until it's writable.
      await chmod(path, 0o666).catch(() => {});
    }
  }
}

/** Deletes a chat's folder; gone already is fine. The folder itself may be a link: only it goes. */
export async function deleteChatFolder(dir: string): Promise<void> {
  const st = await lstat(dir).catch((err) => {
    if (code(err) === "ENOENT") return null;
    throw err;
  });
  if (!st) return;
  if (st.isSymbolicLink()) return removeLink(dir);
  await removeLinksIn(dir);
  // No link is left inside, so a recursive delete stays within the folder.
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
