// What's left of a worktree whose making was cut short, because the engine died in it. Recovery
// removes that first, so the worktree can be made again (lifecycle.md §10.4).
// quirk: GIT-028
import { existsSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { deleteFolder } from "./disk.ts";
import { GitError } from "./errors.ts";
import { normalizePath, resolveRealPath, samePath } from "./paths.ts";
import { inRepoLane } from "./repo-lane.ts";
import type { Git } from "./run.ts";
import { unmergedCount } from "./unmerged.ts";
import {
  adminDirOf,
  BRANCH_PREFIX,
  branchTip,
  type CreateWorktreeOptions,
  listWorktrees,
  validateSlug,
  type WorktreeEntry,
} from "./worktrees.ts";

/**
 * How long to wait for a Git command that outlived the engine. A lock that is there for longer
 * counts as one left by a Git that was killed.
 */
const GIT_BUSY_MS = 60_000;

/**
 * Removes what a `createWorktree` for `slug` left when the engine died in it, so it can be made
 * again: the worktree on its branch, whole or half made, and the branch. Only for one that nothing
 * has worked in; commits no other branch holds still refuse it (`unmerged`), and so does the branch
 * being checked out anywhere but under `root` (`not-owned`).
 */
export async function clearCutWorktree(
  git: Git,
  o: Pick<CreateWorktreeOptions, "repo" | "root" | "slug">,
): Promise<void> {
  validateSlug(o.slug);
  const repo = normalizePath(o.repo);
  const branch = `refs/heads/${BRANCH_PREFIX}${o.slug}`;
  const find = async () => (await listWorktrees(git, repo)).find((e) => e.branch === branch);
  let left = await find();
  for (const until = Date.now() + GIT_BUSY_MS; (await gitIsIn(left)) && Date.now() < until; ) {
    await sleep(250);
    left = await find();
  }
  if (left) {
    // It has no marker yet, so where it is says whose it is.
    const root = await resolveRealPath(o.root).catch(() => normalizePath(o.root));
    if (left.main || !samePath(path.dirname(left.path), root)) {
      throw new GitError("not-owned", `Mythra didn't make the folder with ${branch}: ${left.path}`);
    }
  }
  const tip = await branchTip(git, repo, branch);
  const own = tip ? await unmergedCount(git, repo, [tip], "HEAD", branch) : 0;
  if (own > 0) {
    throw new GitError("unmerged", `${own} commit(s) on ${branch} aren't on any other branch`);
  }
  const at = left?.path;
  if (at) {
    await inRepoLane(git, repo, async () => {
      // quirk: GIT-031
      await deleteFolder(at);
      // Twice: one left locked, by a Git that was killed, goes too.
      await git.run(["worktree", "remove", "--force", "--force", at], { cwd: repo });
    });
  }
  if (tip) await git.run(["update-ref", "-d", branch, tip], { cwd: repo });
}

/**
 * Whether a Git command is still making or filling a worktree: it keeps the worktree, or its index,
 * locked until it's done.
 * quirk: PLATFORM-038
 */
async function gitIsIn(w: WorktreeEntry | undefined): Promise<boolean> {
  if (!w) return false;
  if (w.locked) return true;
  const adminDir = await adminDirOf(w.path);
  return adminDir !== null && existsSync(path.join(adminDir, "index.lock"));
}
