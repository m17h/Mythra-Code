// The repository's stash list, by commit rather than by place. `git stash drop` takes a place in the list,
// and the user (or another tool) can add or take one at any moment, which moves every place.
import { GitError } from "./errors.ts";
import type { Git } from "./run.ts";

/** Where `stash` is in the list (`stash@{0}` is the newest), or null when it isn't. */
export async function stashAt(git: Git, cwd: string, stash: string): Promise<string | null> {
  const out = await git.text(["stash", "list", "--format=%H"], { cwd });
  const at = out.split("\n").indexOf(stash);
  return at === -1 ? null : `stash@{${at}}`;
}

/** Puts `stash` on the list under its own message, unless it's there. */
export async function storeStash(git: Git, cwd: string, stash: string): Promise<void> {
  if (await stashAt(git, cwd, stash)) return;
  const name = await git.text(["show", "-s", "--format=%s", stash], { cwd });
  await git.run(["stash", "store", "-m", name, stash], { cwd });
  if (!(await stashAt(git, cwd, stash))) {
    throw new GitError("git-failed", "Git didn't keep the stash with your changes.");
  }
}

/**
 * Takes `stash` off the list. When the list moved in between and Git dropped another one, that one goes
 * back on it: Git says which commit it dropped, and the commit is still there.
 * quirk: GIT-049
 */
export async function dropStash(git: Git, cwd: string, stash: string): Promise<void> {
  for (let tries = 0; tries < 5; tries++) {
    const at = await stashAt(git, cwd, stash);
    if (!at) return;
    const r = await git.run(["stash", "drop", at], { cwd, okCodes: [0, 1] });
    const dropped = /\(([0-9a-f]{40,64})\)\s*$/.exec(r.stdout.toString("utf8"))?.[1];
    if (dropped === stash) return;
    if (dropped) await storeStash(git, cwd, dropped);
  }
}
