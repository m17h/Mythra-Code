// Which commits would go with a worktree's branch. A branch is deleted only when this says none.
import type { Git } from "./run.ts";

/** `git rev-list` arguments: what `tips` reach and no other local branch does. */
function onlyOn(tips: readonly string[], branch: string): string[] {
  // `--exclude` before `--branches` matches names without the `refs/heads/` prefix.
  const own = `--exclude=${branch.replace(/^refs\/heads\//, "")}`;
  return [...tips, "--not", own, "--branches"];
}

async function count(git: Git, cwd: string, revs: readonly string[]): Promise<number> {
  return Number.parseInt(await git.text(["rev-list", "--count", ...revs], { cwd }), 10);
}

/** Commits reachable from `tips` that neither the base nor any other local branch holds. */
export async function unmergedCount(
  git: Git,
  cwd: string,
  tips: readonly string[],
  base: string,
  branch: string,
): Promise<number> {
  return tips.length === 0 ? 0 : count(git, cwd, [...onlyOn(tips, branch), base]);
}

/**
 * How many commits would be lost with `branch`. The commit it was made from doesn't count as kept
 * because it was there first: the branch of the task it was forked from can be gone by now, and this one
 * then holds that task's work alone. Unless the user had it in the project folder (`repo`) once, as a
 * commit they amended since: that is theirs, and Git's own log of the folder still has it.
 */
export async function lostWith(
  git: Git,
  repo: string,
  o: { tips: readonly string[]; base: string; branch: string },
): Promise<number> {
  if (o.tips.length === 0) return 0;
  const alone = onlyOn(o.tips, o.branch);
  const all = await count(git, repo, alone);
  if (all === 0) return 0;
  const since = await count(git, repo, [...alone, o.base]);
  if (since > 0) return since;
  const kept = await count(git, repo, [...alone, "--tags", "--remotes"]);
  if (kept === 0) return 0;
  const log = await git.run(["log", "-g", "--format=%H", "HEAD", "--"], {
    cwd: repo,
    okCodes: [0, 128],
  });
  return log.stdout.toString("utf8").split("\n").includes(o.base) ? 0 : kept;
}
