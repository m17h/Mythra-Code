// `files.search` (decisions/0010, M3.29): the files a message can mention. The folder is the one the
// thread works in (its worktree, the project folder, a chat's own folder). For a new thread it's the
// project's folder, and in a Git project with a commit only the tracked files, since the thread starts
// in a new worktree from HEAD. In a Git work tree Git lists them, so its ignore rules apply; elsewhere a
// bounded walk does. Each listing is kept briefly, since every keystroke asks again. A path comes
// back only when its real path, every link and junction resolved, is a file inside the folder:
// Git lists files through a junction and links by their own name.
// quirk: GIT-025
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  type Checkout,
  FILE_SEARCH_LIMITS,
  type FileSearchResult,
  type ProjectId,
  type ThreadId,
} from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import { invalidState, notFound } from "../engine/errors.ts";
import type { GitPort } from "../engine/ports.ts";
import { loadCheckout, loadProject, loadThread } from "../engine/rows.ts";
import { isInside } from "../visuals/paths.ts";
import { type RankEntry, rankEntries, rankFiles } from "./rank.ts";
import { walkFiles } from "./walk.ts";

/** How many files a folder's listing reads; the rest aren't searched (`truncated`). */
export const LISTED_FILES = 50_000;
const WALK_DIRS = 5_000;
const KEEP_MS = 10_000;
const KEEP_FOLDERS = 16;

export type FileSearchParams = ({ threadId: ThreadId } | { projectId: ProjectId }) & {
  query: string;
  limit?: number;
};

interface Folder {
  path: string;
  git: boolean;
  /** Git's tracked files only: what a new worktree from HEAD will hold. */
  tracked: boolean;
}

interface Listing {
  root: string | null;
  entries: RankEntry[];
  truncated: boolean;
}

/** The folder a search reads, refusing the ones a message can't mention files from. */
async function folderOf(core: EngineCore, p: FileSearchParams): Promise<Folder> {
  const { store } = core;
  if ("projectId" in p) {
    const project = await loadProject(store, p.projectId);
    if (!project) throw notFound("project", p.projectId);
    // The chats folder holds every chat's own folder: a new chat's is still empty.
    if (project.builtin === "chats") throw invalidState("chats", "A new chat has no files yet.");
    if (project.state === "removed") throw invalidState("removed", "This project was removed.");
    const git = project.kind === "git";
    // Without a commit it starts in the project folder itself (GIT-019).
    return { path: project.path, git, tracked: git && project.hasCommit !== false };
  }
  const thread = await loadThread(store, p.threadId);
  if (!thread) throw notFound("thread", p.threadId);
  const project = await loadProject(store, thread.projectId);
  if (!project) throw notFound("project", thread.projectId);
  const checkout: Checkout | null = thread.checkoutId
    ? await loadCheckout(store, thread.checkoutId)
    : null;
  if (checkout?.removedAt) throw invalidState("removed", "This thread's worktree was removed.");
  return {
    path: checkout && checkout.path !== "" ? checkout.path : project.path,
    git: project.kind === "git" && checkout?.kind !== "conversationOnly",
    tracked: false,
  };
}

async function list(git: GitPort, folder: Folder): Promise<Listing> {
  const root = await realpath(folder.path).catch(() => null);
  if (!root) return { root, entries: [], truncated: false };
  const listed =
    (folder.git &&
      (await git
        .listFiles?.(folder.path, { maxFiles: LISTED_FILES, tracked: folder.tracked })
        .catch(() => null))) ||
    (await walkFiles(folder.path, { maxFiles: LISTED_FILES, maxDirs: WALK_DIRS }));
  return { root, entries: rankEntries(listed.files), truncated: listed.truncated };
}

/** Kept per engine: the folders searched lately, and their listings. */
class FileIndex {
  readonly #kept = new Map<string, { at: number; listing: Promise<Listing> }>();

  listing(core: EngineCore, folder: Folder): Promise<Listing> {
    const key = `${folder.git ? (folder.tracked ? "tracked" : "git") : "walk"}:${folder.path}`;
    const now = core.ports.clock.now();
    const hit = this.#kept.get(key);
    if (hit && now - hit.at < KEEP_MS) return hit.listing;
    const listing = list(core.ports.git, folder);
    this.#kept.delete(key);
    this.#kept.set(key, { at: now, listing });
    listing.catch(() => this.#kept.delete(key));
    while (this.#kept.size > KEEP_FOLDERS) {
      const oldest = this.#kept.keys().next().value;
      if (oldest === undefined) break;
      this.#kept.delete(oldest);
    }
    return listing;
  }
}

const indexes = new WeakMap<EngineCore, FileIndex>();

/** A file inside `root` by its real path, and not reached through `..`. */
async function inside(root: string, rel: string): Promise<boolean> {
  if (isAbsolute(rel) || rel.split("/").includes("..")) return false;
  const real = await realpath(join(root, rel)).catch(() => null);
  if (!real || !isInside(root, real)) return false;
  return (await stat(real).catch(() => null))?.isFile() === true;
}

export async function searchFiles(
  core: EngineCore,
  p: FileSearchParams,
): Promise<FileSearchResult> {
  const folder = await folderOf(core, p);
  let index = indexes.get(core);
  if (!index) {
    index = new FileIndex();
    indexes.set(core, index);
  }
  const { root, entries, truncated } = await index.listing(core, folder);
  const limit = Math.min(p.limit ?? FILE_SEARCH_LIMITS.defaultResults, FILE_SEARCH_LIMITS.results);
  if (!root) return { files: [], truncated };
  const ranked = rankFiles(entries, p.query);
  const files: { path: string }[] = [];
  // Checked a batch at a time, in order; a folder of escaping links can't make this unbounded.
  const budget = limit * 4;
  for (let at = 0; at < ranked.length && at < budget && files.length < limit; ) {
    const batch = ranked.slice(at, at + (limit - files.length));
    at += batch.length;
    const ok = await Promise.all(batch.map((e) => inside(root, e.path)));
    batch.forEach((e, i) => {
      if (ok[i]) files.push({ path: e.path });
    });
  }
  return { files, truncated };
}
