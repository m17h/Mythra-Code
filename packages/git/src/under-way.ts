// What Git leaves in its folder while someone is in the middle of something there. A commit made then
// would be the wrong one: conflict marks as if they were the work, and a merge without its other side.
import { existsSync } from "node:fs";
import path from "node:path";
import { splitNul } from "./parse.ts";
import { locateHead } from "./repo.ts";
import type { Git } from "./run.ts";

const MARKS: readonly (readonly [string, string])[] = [
  // First: a rebase can stop at a merge or a pick of its own.
  ["rebase-merge", "a rebase"],
  ["rebase-apply", "a rebase"],
  ["MERGE_HEAD", "a merge"],
  ["CHERRY_PICK_HEAD", "a cherry-pick"],
  ["REVERT_HEAD", "a revert"],
];

/** "a merge", "a rebase"...; null when nothing is. `gitDir` is the checkout's own (a worktree's). */
export const underWay = (gitDir: string): string | null =>
  MARKS.find(([file]) => existsSync(path.join(gitDir, file)))?.[1] ?? null;

export interface UnfinishedWork {
  /** "a merge"; null for conflicts without one (`git stash pop`, `git checkout -m`). */
  what: string | null;
  /** The files with conflicts nobody has resolved. */
  conflicts: string[];
}

// quirk: GIT-054
/** What's unfinished in the checkout at `at`, or null. */
export async function unfinishedWork(git: Git, at: string): Promise<UnfinishedWork | null> {
  const { root: cwd, gitDir } = await locateHead(git, at);
  const what = underWay(gitDir);
  // `<mode> <blob> <stage>\t<path>`, up to three for each path.
  const listed = splitNul((await git.run(["ls-files", "-u", "-z"], { cwd })).stdout);
  const conflicts = [...new Set(listed.map((b) => b.toString("utf8").replace(/^[^\t]*\t/, "")))];
  return what || conflicts.length > 0 ? { what, conflicts } : null;
}
