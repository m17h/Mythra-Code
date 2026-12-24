// A `read-tree -u` that stopped while it wrote files: a filter failed (Git LFS without the file), or a
// program has one of them open. Git leaves what it wrote by then, and doesn't write its index.
// quirk: GIT-058
import { lstat } from "node:fs/promises";
import path from "node:path";
import { diskTree } from "./disk-tree.ts";
import { changedPaths } from "./keep.ts";
import { locateRepo } from "./repo.ts";
import { restorePaths } from "./restore-paths.ts";
import type { Git } from "./run.ts";

/** What Git says when it looked at every file first and refused: nothing was written then. */
const REFUSED =
  /Cannot merge\.|would be (?:overwritten|removed) by merge|would lose untracked files in|cannot checkout new HEAD|Refusing to remove|resolve your current index/;

export const refusedToMove = (stderr: string): boolean => REFUSED.test(stderr);

/** A file's time and this process's clock can be a tick apart. */
const CLOCK_SLACK_MS = 100;

/**
 * Puts the files that a move from `from` to `to`, begun at `since`, did write or remove back as `from`
 * has them. A file that is neither as `to` has it nor gone isn't the move's, and stays.
 */
export async function putHalfMovedBack(
  git: Git,
  at: string,
  o: { from: string; to: string; since: number },
): Promise<void> {
  const { root } = await locateRepo(git, at);
  const blob = (side: string) => side.split(" ")[1];
  const moves = await changedPaths(git, root, o.from, o.to);
  const goal = new Map(moves.map((c) => [c.file, blob(c.to)]));
  const now = await diskTree(git, root, o.from, [...goal.keys()]);
  const paths: string[] = [];
  for (const c of await changedPaths(git, root, o.from, now)) {
    const seen = await lstat(path.join(root, c.file)).catch(() => null);
    // Written before the move began: it was like that already.
    const written = seen !== null && seen.ctimeMs >= o.since - CLOCK_SLACK_MS;
    if (seen === null || (written && blob(c.to) === goal.get(c.file))) paths.push(c.file);
  }
  await restorePaths(git, root, { from: now, to: o.from, paths });
}
