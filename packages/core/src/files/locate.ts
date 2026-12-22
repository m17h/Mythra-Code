// `files.locate`: which paths an agent mentioned are real files or folders, so its reply can link to
// them. `host.reveal` asks the same question again before it shows one, so nothing outside the
// thread's checkout and project folder is ever shown. Relative paths resolve against the checkout, or
// the project folder once the checkout is gone. A path counts by its real path, every link and
// junction resolved.
import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { LocatedFile } from "@mythra/protocol";
import { isChats } from "../engine/chats.ts";
import { notFound } from "../engine/errors.ts";
import type { GitPort } from "../engine/ports.ts";
import { loadCheckout, loadProject, loadThread } from "../engine/rows.ts";
import type { Store } from "../store/store.ts";
import { isInside } from "../visuals/paths.ts";

/** Paths checked at once: each is a handful of lookups on disk. */
const AT_ONCE = 16;

/** The folders the thread's files may be in; relative paths resolve against the first. */
async function foldersOf(store: Store, threadId: string): Promise<string[]> {
  const thread = await loadThread(store, threadId);
  if (!thread || thread.removedAt) throw notFound("thread", threadId);
  const project = await loadProject(store, thread.projectId);
  const checkout = thread.checkoutId ? await loadCheckout(store, thread.checkoutId) : null;
  const folders: string[] = [];
  if (checkout && !checkout.removedAt && checkout.path !== "") folders.push(checkout.path);
  // The chats project's folder holds every chat's own folder: a chat sees only its own.
  if (project && project.state !== "removed" && !isChats(project)) folders.push(project.path);
  return folders;
}

/** Nothing a path can't hold, and no Windows stream (`a.txt:hidden`) or drive-relative path. */
function plain(path: string): boolean {
  if (/[\p{Cc}"]/u.test(path)) return false;
  return process.platform !== "win32" || !path.replace(/^[A-Za-z]:[\\/]/, "").includes(":");
}

export async function locateFiles(
  store: Store,
  git: Pick<GitPort, "realPath">,
  threadId: string,
  paths: readonly string[],
): Promise<LocatedFile[]> {
  const folders = await foldersOf(store, threadId);
  const base = folders[0];
  if (base === undefined) return [];
  // quirk: PLATFORM-010
  // realPath refuses a network path from its text, and a link to one before following it.
  const real = (p: string) => git.realPath(p).catch(() => null);
  const roots = (await Promise.all(folders.map(real))).filter((r) => r !== null);
  const locate = async (path: string): Promise<LocatedFile | null> => {
    if (!plain(path)) return null;
    const fullPath = await real(isAbsolute(path) ? path : resolve(base, path));
    if (!fullPath || !roots.some((root) => isInside(root, fullPath))) return null;
    const st = await stat(fullPath).catch(() => null);
    return st?.isFile() || st?.isDirectory() ? { path, fullPath, dir: st.isDirectory() } : null;
  };
  const wanted = [...new Set(paths)];
  const found: LocatedFile[] = [];
  for (let at = 0; at < wanted.length; at += AT_ONCE) {
    const batch = await Promise.all(wanted.slice(at, at + AT_ONCE).map(locate));
    found.push(...batch.filter((f) => f !== null));
  }
  return found;
}
