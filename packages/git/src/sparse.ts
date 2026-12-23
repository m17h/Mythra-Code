// Sparse checkouts: Git leaves the files outside the chosen folders off the disk and marks them in the
// index. A snapshot takes what's marked for unchanged, not deleted, and what somebody made out there along.
// quirk: GIT-024
import { existsSync } from "node:fs";
import path from "node:path";
import { splitNul } from "./parse.ts";
import type { RepoLocation } from "./repo.ts";
import { CHECKOUT_TIMEOUT_MS, type Env, type Git } from "./run.ts";

/** Whether this checkout is one, or was once. It costs a look at one file. */
export function maybeSparse(loc: Pick<RepoLocation, "gitDir">): boolean {
  return existsSync(path.join(loc.gitDir, "info", "sparse-checkout"));
}

/**
 * Marks in `work` what the user's own index (`staged`) says isn't in a sparse checkout, so those files
 * don't count as deleted. Both hold the same paths.
 */
export async function markSkipped(
  git: Git,
  o: { cwd: string; staged: Env; work: Env },
): Promise<void> {
  const max = { maxOutputBytes: Number.MAX_SAFE_INTEGER };
  const list = await git.run(["ls-files", "-t", "-z"], { cwd: o.cwd, env: o.staged, ...max });
  const skipped = splitNul(list.stdout).filter((line) => line[0] === 0x53 /* S */);
  if (skipped.length === 0) return;
  const input = Buffer.concat(skipped.flatMap((line) => [line.subarray(2), Buffer.from([0])]));
  const args = ["update-index", "-z", "--skip-worktree", "--stdin"];
  await git.run(args, { cwd: o.cwd, env: o.work, input });
}

/**
 * After `read-tree -u` of `tree`, which leaves out all that isn't in the chosen folders: writes what
 * `tree` has there that `base` doesn't have the same.
 */
export async function writeOutside(
  git: Git,
  loc: Pick<RepoLocation, "root" | "gitDir">,
  base: string,
  tree: string,
): Promise<void> {
  if (!maybeSparse(loc)) return;
  const cwd = loc.root;
  const diff = ["diff-tree", "-r", "-z", "--no-renames", "--name-only", "--diff-filter=d"];
  const { stdout: input } = await git.run([...diff, base, tree], { cwd });
  if (input.length === 0) return;
  const write = ["checkout-index", "-f", "--ignore-skip-worktree-bits", "-z", "--stdin"];
  await git.run(write, { cwd, input, timeoutMs: CHECKOUT_TIMEOUT_MS });
}
