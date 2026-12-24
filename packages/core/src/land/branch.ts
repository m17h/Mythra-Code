// Moving a local branch forward: the folder it's checked out in follows, or only the ref moves when
// no folder has it. Land and the plan's tick (plans/tick.ts) both end here. Every move is a
// compare-and-set that refuses with nothing changed (GitError `dirty` or `head-moved`).
import { fastForwardCheckout, type Git, listWorktrees, locateRepo, moveRef } from "@mythra/git";
import type { Checkout } from "@mythra/protocol";
import { parseDoc } from "../engine/rows.ts";
import { Lanes } from "../engine/support.ts";
import type { Store } from "../store/store.ts";

/**
 * One move at a time per repository. A folder no thread uses has no lease, and of two moves there
 * at once, the one that loses would put the winner's files back.
 */
const moves = new Lanes();

/** The folder `branch` is checked out in (usually the project folder); null when none has it. */
export async function folderOfBranch(
  git: Git,
  repo: string,
  branch: string,
): Promise<string | null> {
  const ref = `refs/heads/${branch}`;
  const all = await listWorktrees(git, repo);
  return all.find((e) => e.branch === ref && !e.prunable)?.path ?? null;
}

/** The checkout threads use at this real path, whose lease a Git op there takes; null without one. */
export async function checkoutAt(store: Store, identity: string): Promise<Checkout | null> {
  return parseDoc<Checkout>(
    await store.get(
      `SELECT doc FROM checkouts WHERE identity = ?
         AND json_extract(doc, '$.removedAt') IS NULL ORDER BY created_at LIMIT 1`,
      [identity],
    ),
  );
}

/** Runs `job` while no branch of this repository moves. */
export async function whileStill<T>(git: Git, repo: string, job: () => Promise<T>): Promise<T> {
  // quirk: GIT-008
  const { commonDir } = await locateRepo(git, repo);
  return moves.lane(commonDir).run(job);
}

/**
 * Fast-forwards `branch` from `from` to `to`. `folder` is `folderOfBranch`'s answer. `around` runs the
 * move itself, and what has to happen right before and after it.
 */
export async function advanceBranch(
  git: Git,
  repo: string,
  o: {
    branch: string;
    folder: string | null;
    from: string;
    to: string;
    message: string;
    around?: (move: () => Promise<void>) => Promise<void>;
  },
): Promise<void> {
  const { folder, from, to, message } = o;
  const move = () =>
    folder
      ? fastForwardCheckout(git, { cwd: folder, from, to, message })
      : moveRef(git, repo, { ref: `refs/heads/${o.branch}`, from, to, message });
  await whileStill(git, repo, () => (o.around ? o.around(move) : move()));
}
