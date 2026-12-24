// "Commit them first" on the new-thread screen: everything uncommitted in the user's own folder, as one
// commit on the branch that's checked out. New files are looked at as in a first commit (left-out.ts):
// what looks like a secret, is very large or is a repository of its own stays uncommitted, and is reported.
// Runs no hook and pushes nothing.
import { existsSync } from "node:fs";
import path from "node:path";
import { shortBranch } from "./branches.ts";
import { GitError } from "./errors.ts";
import type { GitIdentity } from "./identity.ts";
import { changedPaths, indexEntry, keepTree, treeWithEntries } from "./keep.ts";
import { type LeftOut, sortFiles, withoutSecretText } from "./left-out.ts";
import { locateHead, readStatus } from "./repo.ts";
import type { Git } from "./run.ts";
import { captureTrees } from "./snapshots.ts";

export interface CommittedChanges {
  commit: string;
  branch: string;
  /** How many files the commit changes. */
  files: number;
  leftOut: LeftOut[];
  /** False when the commit is made but Git's index couldn't be set to it (GIT-023). */
  indexReset: boolean;
}

/** What Git leaves in its folder while the user is in the middle of something. */
const UNDER_WAY: readonly (readonly [string, string])[] = [
  ["MERGE_HEAD", "a merge"],
  ["rebase-merge", "a rebase"],
  ["rebase-apply", "a rebase"],
  ["CHERRY_PICK_HEAD", "a cherry-pick"],
  ["REVERT_HEAD", "a revert"],
];

/** The untracked files a commit nobody reviewed shouldn't take. */
async function heldBack(git: Git, cwd: string): Promise<LeftOut[]> {
  const fresh = (await readStatus(git, cwd)).filter((e) => e.index === "?").map((e) => e.path);
  const { take, leftOut } = await sortFiles(cwd, fresh);
  return [...leftOut, ...(await withoutSecretText(git, cwd, take)).leftOut];
}

// quirk: GIT-046
/** `branch`: the one the user saw; refused when another is checked out by now. */
export async function commitChanges(
  git: Git,
  at: string,
  o: { branch: string; message: string; who?: GitIdentity | null },
): Promise<CommittedChanges> {
  const loc = await locateHead(git, at);
  const { head, headTree, root: cwd } = loc;
  if (shortBranch(loc.branch) !== o.branch) {
    throw new GitError("head-moved", `The folder isn't on ${o.branch} any more.`);
  }
  if (!head) throw new GitError("invalid", "This repository has no commits yet.");
  const busy = UNDER_WAY.find(([file]) => existsSync(path.join(loc.gitDir, file)));
  if (busy) {
    throw new GitError("invalid", `Git is in the middle of ${busy[1]} here. Finish that first.`);
  }
  const leftOut = await heldBack(git, cwd);
  const live = (await captureTrees(git, loc)).tree;
  const from = headTree ?? `${head}^{tree}`;
  const held = new Set(leftOut.map((l) => l.path));
  const taken = (await changedPaths(git, cwd, from, live)).filter((c) => !held.has(c.file));
  if (taken.length === 0) {
    const why = leftOut.length > 0 ? "Only files that shouldn't be committed are left." : "";
    throw new GitError("invalid", `There's nothing to commit. ${why}`.trim());
  }
  const tree = held.size > 0 ? await treeWithEntries(git, cwd, from, taken.map(indexEntry)) : live;
  const kept = await keepTree(git, {
    cwd,
    tree,
    expectedHead: head,
    message: o.message,
    who: o.who ?? undefined,
  });
  const { commit, indexReset } = kept;
  return { commit, branch: o.branch, files: taken.length, leftOut, indexReset };
}
