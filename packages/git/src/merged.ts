// Is a branch's work already on a target? Ancestry alone says no after a squash or rebase merge
// (GitHub's "Squash and merge" makes a new commit), so a branch is merged when any of these holds:
// - `merged`: its tip is an ancestor of the target;
// - `rebased`: every commit of it has an equivalent patch on the target (`git cherry`), which says
//   nothing of merges: one of its own can hold changes its two sides didn't have;
// - `squashed`: merging it into the target would change nothing (the target's tree already holds
//   its changes), computed in memory with `merge-tree`.
// Anything else (a conflict, a change the target doesn't have) is not merged, so cleanup keeps it.
import { isAncestor, mergeTrees, treeOf } from "./land.ts";
import type { Git } from "./run.ts";

export type MergedHow = "merged" | "rebased" | "squashed";

export async function mergedInto(
  git: Git,
  cwd: string,
  o: { tip: string; target: string },
): Promise<MergedHow | null> {
  if (await isAncestor(git, cwd, o.tip, o.target)) return "merged";
  const cherry = (await git.text(["cherry", o.target, o.tip], { cwd }))
    .split("\n")
    .filter((l) => l !== "");
  if (cherry.length > 0 && cherry.every((l) => l.startsWith("-"))) {
    const merges = ["rev-list", "--merges", "--max-count=1", o.tip, "--not", o.target];
    if ((await git.text(merges, { cwd })) === "") return "rebased";
  }
  const m = await mergeTrees(git, cwd, o.target, o.tip);
  if (m.conflicts.length === 0 && m.tree === (await treeOf(git, cwd, o.target))) return "squashed";
  return null;
}
