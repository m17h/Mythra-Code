// The commit new work on a branch starts from: the newest the branch has here or on its remote. Only
// reads the user's repository: the remote's commits come in under a private ref for a moment
// (`fetchBranch`), Git may note where the remote's branch is, and neither the branch nor any folder moves.
import { branchTip } from "./branches.ts";
import { GitError, isGitError } from "./errors.ts";
import { isAncestor } from "./land.ts";
import { fetchBranch, type RemoteBranch, upstreamOf } from "./remote.ts";
import type { Git } from "./run.ts";

export type Latest = { commit: string } & (
  | {
      /** `local`: the branch as it is here, with nothing newer to get. */
      from: "local";
    }
  | {
      /** `remote`: the remote's, `ahead` commits after the branch here. */
      from: "remote";
      upstream: RemoteBranch;
      ahead: number;
    }
  | {
      /** `diverged`: the branch as it is here; it and the remote's each have commits of their own. */
      from: "diverged";
      upstream: RemoteBranch;
    }
  | {
      /** `unreached`: the branch as it is here; the remote couldn't be asked. */
      from: "unreached";
      upstream: RemoteBranch;
      why: "timeout" | "refused" | "untrusted" | "failed";
    }
);

const REFUSED =
  /Authentication failed|could not read (?:Username|Password)|Permission denied|terminal prompts disabled|Repository not found|returned error: 40[134]/i;

// quirk: GIT-045
/**
 * Asks the branch's remote, once and for at most `timeoutMs`, and never prompts. Throws only when the
 * branch isn't here (`not-found`).
 */
export async function latestOf(
  git: Git,
  cwd: string,
  branch: string,
  o: { timeoutMs: number },
): Promise<Latest> {
  const commit = await branchTip(git, cwd, branch);
  if (!commit) throw new GitError("not-found", `There's no branch ${branch} here any more`);
  const upstream = await upstreamOf(git, cwd, branch);
  if (!upstream) return { from: "local", commit };
  try {
    const tip = await fetchBranch(git, cwd, { ...upstream, timeoutMs: o.timeoutMs });
    if (!tip || tip === commit) return { from: "local", commit };
    if (await isAncestor(git, cwd, tip, commit)) return { from: "local", commit };
    if (!(await isAncestor(git, cwd, commit, tip))) return { from: "diverged", commit, upstream };
    const count = await git.text(["rev-list", "--count", `${commit}..${tip}`], { cwd });
    return { from: "remote", commit: tip, upstream, ahead: Number(count) || 1 };
  } catch (err) {
    if (!isGitError(err)) throw err;
    const refused =
      err.code === "github-sign-in" || err.code === "github-denied" || REFUSED.test(err.stderr);
    const said = err.code === "timeout" || err.code === "untrusted" ? err.code : null;
    const why = said ?? (refused ? "refused" : "failed");
    return { from: "unreached", commit, upstream, why };
  }
}
