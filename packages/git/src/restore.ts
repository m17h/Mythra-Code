import { GitError } from "./errors.ts";
import { locateHead } from "./repo.ts";
import { CHECKOUT_TIMEOUT_MS, type Git } from "./run.ts";
import { captureTrees, type Snapshot } from "./snapshots.ts";
import { writeOutside } from "./sparse.ts";
import { type CreatedWorktree, createWorktree, runSetup, type SetupHook } from "./worktrees.ts";

export interface RestoreOptions {
  repo: string;
  snapshot: Snapshot;
  root: string;
  slug: string;
  /** Runs only after the restored content is verified. */
  setup?: SetupHook;
}

/**
 * Restore a snapshot into a new managed worktree: HEAD at the snapshot's HEAD, the index at its
 * staged state, the files at its working tree. The result is re-hashed from disk and compared
 * with the snapshot before anything else runs there; a mismatch throws `restore-mismatch` and
 * leaves the worktree in place for inspection (it carries Mythra's marker, so it can be removed).
 */
export async function restoreSnapshot(git: Git, o: RestoreOptions): Promise<CreatedWorktree> {
  const snap = o.snapshot;
  if (!snap.head) {
    throw new GitError(
      "invalid",
      "This snapshot was taken on an unborn branch; there's no commit to branch from",
    );
  }
  const wt = await createWorktree(git, {
    repo: o.repo,
    root: o.root,
    slug: o.slug,
    base: snap.head,
  });
  const cwd = wt.path;
  // The fresh worktree holds nothing but the checkout, so writing the snapshot's files here can't
  // overwrite anything the user owns (GIT-011): no clean, no ignored neighbours.
  await git.run(["read-tree", "--reset", "-u", snap.tree], { cwd, timeoutMs: CHECKOUT_TIMEOUT_MS });
  await writeOutside(
    git,
    { root: cwd, gitDir: wt.adminDir },
    snap.indexTree ?? snap.head,
    snap.tree,
  );
  // Then the index alone goes back to the staged state; files the snapshot had untracked stay so.
  // `--reset` keeps its marks, so what a sparse checkout leaves out doesn't show as deleted (GIT-024).
  await git.run(["read-tree", "--reset", snap.indexTree ?? snap.head], { cwd });
  await git.run(["update-index", "-q", "--refresh"], { cwd, okCodes: [0, 1] });

  const loc = await locateHead(git, cwd);
  const now = await captureTrees(git, loc);
  const problems: string[] = [];
  if (now.head !== snap.head) problems.push(`HEAD is ${now.head}, expected ${snap.head}`);
  if (now.tree !== snap.tree) {
    const names = await git.text(["diff-tree", "-r", "--name-only", snap.tree, now.tree], { cwd });
    problems.push(`files differ: ${names.split("\n").slice(0, 20).join(", ")}`);
  }
  if (snap.indexTree && now.indexTree !== snap.indexTree) problems.push("staged state differs");
  if (problems.length > 0) {
    throw new GitError(
      "restore-mismatch",
      `Restore into ${cwd} didn't verify: ${problems.join("; ")}`,
    );
  }
  const setup = o.setup ? await runSetup(o.setup, cwd, wt.branch) : null;
  return { ...wt, setup };
}
