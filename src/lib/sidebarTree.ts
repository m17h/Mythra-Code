import type { Thread } from "../types";
import { normalizedProjectPath } from "./paths";

/**
 * Pure shaping for the sidebar tree (01 P5, P16): which threads a group
 * lists, which nest under a parent, and how many show before "Show N more".
 * Shared by this computer's tree and a remote device's.
 */

/** Roots shown before "Show N more" (pinned rows and the open row always show). */
export const GROUP_PAGE_SIZE = 6;

export interface ThreadTreeShape<T> {
  /** Top-level rows: pinned first, then most recent. */
  roots: T[];
  /** Sub-agents under the root they belong to, most recent first. */
  children: Record<string, T[]>;
}

/**
 * Nest sub-agents under their top parent when that parent is listed here;
 * a sub-agent whose parent isn't listed stays a root (its card names the
 * parent). `rootOf` returns the top parent ID of a sub-agent, or undefined
 * for a main thread.
 */
export function shapeThreadTree<T extends { id: string; updatedAt: number }>(
  threads: readonly T[],
  rootOf: (thread: T) => string | undefined,
  pinned: ReadonlySet<string>,
): ThreadTreeShape<T> {
  const ids = new Set(threads.map((thread) => thread.id));
  const roots: T[] = [];
  const children: Record<string, T[]> = {};
  for (const thread of threads) {
    const root = rootOf(thread);
    if (root && root !== thread.id && ids.has(root)) (children[root] ??= []).push(thread);
    else roots.push(thread);
  }
  const recent = (left: T, right: T) => right.updatedAt - left.updatedAt;
  roots.sort((left, right) => Number(pinned.has(right.id)) - Number(pinned.has(left.id)) || recent(left, right));
  for (const list of Object.values(children)) list.sort(recent);
  return { roots, children };
}

/**
 * The page of roots a group shows. Pinned rows always show and don't count
 * toward the page; so does any row in `keep` (the open thread, or the parent
 * of an open sub-agent), wherever it falls.
 */
export function pageRoots<T extends { id: string }>(
  roots: readonly T[],
  options: { showAll: boolean; pinned: ReadonlySet<string>; keep?: ReadonlySet<string>; size?: number },
): { shown: T[]; hidden: number } {
  const size = options.size ?? GROUP_PAGE_SIZE;
  if (options.showAll) return { shown: [...roots], hidden: 0 };
  const shown: T[] = [];
  let unpinned = 0;
  for (const root of roots) {
    const always = options.pinned.has(root.id) || options.keep?.has(root.id);
    if (always || unpinned < size) {
      shown.push(root);
      if (!options.pinned.has(root.id)) unpinned++;
    }
  }
  // "Show 1 more" is a worse deal than the row itself.
  if (roots.length - shown.length === 1) return { shown: [...roots], hidden: 0 };
  return { shown, hidden: roots.length - shown.length };
}

/**
 * The remembered snapshot bucketed by workspace in one pass, for groups
 * other than the open one (their full lists load when they're opened).
 * Archived and hidden threads are left out.
 */
export function rememberedThreadsByWorkspace(
  remembered: Readonly<Record<string, Thread>>,
  bindings: Readonly<Record<string, string>>,
  hidden: ReadonlySet<string>,
): Map<string, Thread[]> {
  const buckets = new Map<string, Thread[]>();
  for (const thread of Object.values(remembered)) {
    if (hidden.has(thread.id)) continue;
    const path = normalizedProjectPath(bindings[thread.id] || thread.cwd || "");
    let bucket = buckets.get(path);
    if (!bucket) buckets.set(path, bucket = []);
    bucket.push(thread);
  }
  return buckets;
}
