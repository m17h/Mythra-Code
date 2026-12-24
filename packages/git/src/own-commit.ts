// "Commit my changes" (Land): the user's own uncommitted changes in some files, and nothing else, as a
// commit on the branch they're on. Made as an object first, so the caller can write down what it's about
// to do; then the branch moves to it by compare-and-set. No file changes, no hook runs, and whatever else
// is staged stays staged.
import { diskTree } from "./disk-tree.ts";
import { GitError } from "./errors.ts";
import { finishKeep, type UnfinishedKeep } from "./finish-keep.ts";
import { INDEX_BUSY_MS, indexLocked } from "./index-lock.ts";
import { changedPaths, stagedChanges, stagedMark } from "./keep.ts";
import { commitTree, waitForIndex } from "./land.ts";
import { stagedTree } from "./own-changes.ts";
import { locateRepo, readHead } from "./repo.ts";
import type { Git } from "./run.ts";

export interface OwnCommit extends UnfinishedKeep {
  /** What it commits, which may be less than was asked: a file changed back has nothing to commit. */
  files: string[];
}

/** The commit of `paths` as they are on disk, on top of `head`; null when they match it already. */
export async function makeOwnCommit(
  git: Git,
  cwd: string,
  o: { head: string; paths: readonly string[]; message: string },
): Promise<OwnCommit | null> {
  const { root } = await locateRepo(git, cwd);
  const tree = await diskTree(git, root, o.head, o.paths);
  const files = (await changedPaths(git, root, o.head, tree)).map((c) => c.file);
  if (files.length === 0) return null;
  const only = new Set(files);
  const all = await stagedChanges(git, root);
  const index = await stagedTree(git, root, { head: o.head, staged: all, paths: only });
  // What the index will look like next to the commit, until it's updated (`finishKeep`).
  const staged = stagedMark(await changedPaths(git, root, tree, index), only);
  const commit = await commitTree(git, root, { tree, parents: [o.head], message: o.message });
  return { commit, parent: o.head, staged, files };
}

/**
 * Moves the branch in `cwd` to a commit `makeOwnCommit` made, then its index. Refused with nothing changed
 * when HEAD moved (`head-moved`) or the index is locked (`index-locked`). Cut short in between,
 * `finishKeep` does the rest.
 */
export async function applyOwnCommit(git: Git, cwd: string, c: OwnCommit): Promise<void> {
  const { root } = await locateRepo(git, cwd);
  const lock = await waitForIndex(git, root, INDEX_BUSY_MS);
  if (lock) throw indexLocked(lock, "");
  const args = ["update-ref", "-m", "commit: before landing (Mythra)", "HEAD", c.commit, c.parent];
  const r = await git.run(args, { cwd: root, okCodes: [0, 1, 128] });
  // quirk: GIT-005
  if (r.code !== 0 || (await readHead(git, root)) !== c.commit) {
    throw new GitError("head-moved", "HEAD moved while your changes were being committed", {
      stderr: r.stderr,
    });
  }
  await finishKeep(git, root, c);
}
