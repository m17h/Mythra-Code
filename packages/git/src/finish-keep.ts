// Finishing a Keep whose commit landed while the index couldn't be updated, usually because of a lock a
// stopped Git command left (PLATFORM-063). The index then still has the kept files as they were before, so
// `git status` shows the kept work staged for removal, and a plain `git commit` would undo it.
import { GitError } from "./errors.ts";
import {
  type ChangedPath,
  changedPaths,
  indexEntry,
  setIndexEntries,
  stagedChanges,
  stagedMark,
} from "./keep.ts";
import { isAncestor } from "./land.ts";
import { readHead } from "./repo.ts";
import type { Git } from "./run.ts";

export interface UnfinishedKeep {
  /** The kept commit, and the commit it was made on. */
  commit: string;
  parent: string;
  /** What the index had for the commit's paths when it couldn't be updated (`IndexSync.staged`). */
  staged: string;
}

export type KeepFinish =
  /** The index has the kept files. `left`: paths someone staged or committed since, left as they are. */
  | { as: "done"; left: number }
  /** HEAD doesn't have the kept commit any more; nothing was changed. */
  | { as: "moved" };

/**
 * Sets the index to HEAD for the paths `commit` changed, where HEAD still has them as `commit` does and
 * the index still has them as it did when Keep was blocked. Files and every other entry stay. Doing it
 * again changes nothing. Throws `index-locked` with nothing done when the index is locked (still).
 * quirk: PLATFORM-074
 */
export async function finishKeep(git: Git, cwd: string, o: UnfinishedKeep): Promise<KeepFinish> {
  const head = await readHead(git, cwd);
  if (!head) return { as: "moved" };
  if (head !== o.commit && !(await isAncestor(git, cwd, o.commit, head))) return { as: "moved" };
  const kept = new Map<string, ChangedPath>();
  for (const c of await changedPaths(git, cwd, o.parent, o.commit)) kept.set(c.file, c);
  const staged = await stagedChanges(git, cwd);
  const untouched = stagedMark(staged, new Set(kept.keys())) === o.staged;
  const set: string[] = [];
  let left = 0;
  for (const now of staged) {
    const c = kept.get(now.file);
    if (!c) continue;
    if (now.from === c.to && (untouched || now.to === c.from)) set.push(indexEntry(c));
    else left++;
  }
  if (!(await setIndexEntries(git, cwd, set))) {
    throw new GitError("git-failed", "Git couldn't update its index.");
  }
  return { as: "done", left };
}
