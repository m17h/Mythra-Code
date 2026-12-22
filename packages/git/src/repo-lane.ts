// One worktree operation at a time in each repository. Git keeps what it knows of a linked worktree
// in a folder of small files (`.git/worktrees/<id>`), and makes and deletes it file by file, with no
// lock that others respect: `worktree prune` deletes one that `worktree add` has just begun, and any
// command that reads the list stops with an error at one that is half made or half gone.
import { locateRepo } from "./repo.ts";
import type { Git } from "./run.ts";

/** The last task of each repository, by the folder its worktrees share. */
const lanes = new Map<string, Promise<unknown>>();

/**
 * Runs `task` once every earlier one for the same repository is done, whichever checkout each was
 * asked through. A task must not ask for the lane again.
 * quirk: GIT-008
 */
export async function inRepoLane<T>(git: Git, at: string, task: () => Promise<T>): Promise<T> {
  const { commonDir } = await locateRepo(git, at);
  const result = (lanes.get(commonDir) ?? Promise.resolve()).then(task);
  const done = result.then(
    () => {},
    () => {},
  );
  lanes.set(commonDir, done);
  void done.then(() => {
    if (lanes.get(commonDir) === done) lanes.delete(commonDir);
  });
  return result;
}
