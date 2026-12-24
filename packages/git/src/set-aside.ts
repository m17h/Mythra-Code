// "Set them aside" (Land): the user's uncommitted changes in some files go into a stash while a branch
// moves, and come back after. The stash has the format of Git's own, so `git stash list` shows it and any
// Git tool can apply it. It's stored before a file changes and dropped only once every file is back, so at
// each step in between the changes are in the stash, in the folder, or in both. Coming back is a merge
// worked out in memory; the files are then written by the same `read-tree` moves Land uses, which refuse as
// a whole over an edit made since. Every step can be done again after a crash.
import { diskTree } from "./disk-tree.ts";
import {
  type ChangedPath,
  changedPaths,
  identityEnv,
  readCommit,
  setIndexEntries,
  stagedChanges,
  treeWithEntries,
} from "./keep.ts";
import { commitTree, mergeTrees, moveFiles, treeOf, waitForIndex } from "./land.ts";
import { entriesOf, fold, stagedTree } from "./own-changes.ts";
import { splitNul } from "./parse.ts";
import { locateRepo, readHead } from "./repo.ts";
import type { Git } from "./run.ts";
import { dropStash, stashAt, storeStash } from "./stash-list.ts";

const namesOf = (changes: readonly ChangedPath[]) => changes.map((c) => c.file);
const isNew = (c: ChangedPath) => /^0+ /.test(c.from);

export interface MadeStash {
  /** The stash's commit. */
  stash: string;
  files: string[];
}

/**
 * A stash of `paths` as they are on disk and staged, as objects only: nothing lists it yet and no file
 * changed. Null when they match `head` already.
 */
export async function makeStash(
  git: Git,
  cwd: string,
  o: { head: string; paths: readonly string[]; name: string },
): Promise<MadeStash | null> {
  const { root } = await locateRepo(git, cwd);
  const all = await diskTree(git, root, o.head, o.paths);
  const paths = new Set(o.paths);
  const inIndex = await stagedChanges(git, root);
  const index = await stagedTree(git, root, { head: o.head, staged: inIndex, paths });
  const headTree = await treeOf(git, root, o.head);
  const [disk, staged] = await Promise.all([
    changedPaths(git, root, headTree, all),
    changedPaths(git, root, headTree, index),
  ]);
  const files = [...new Set([...namesOf(disk), ...namesOf(staged)])].sort();
  if (files.length === 0) return null;
  const identity = await identityEnv(git, root);
  const commit = (tree: string, parents: string[], message: string) =>
    commitTree(git, root, { tree, parents, message, identity });
  const parents = [o.head, await commit(index, [o.head], `index on ${o.name}`)];
  // As Git does, files it doesn't have go in a commit of their own.
  const known = new Set(namesOf(staged));
  const untracked = disk.filter((c) => isNew(c) && !known.has(c.file));
  let tracked = all;
  if (untracked.length > 0) {
    const apart = await treeWithEntries(git, root, "--empty", entriesOf(untracked));
    parents.push(await commit(apart, [], `untracked files on ${o.name}`));
    const rest = disk.filter((c) => !untracked.includes(c));
    tracked = await treeWithEntries(git, root, o.head, entriesOf(rest));
  }
  return { stash: await commit(tracked, parents, o.name), files };
}

interface Saved {
  head: string;
  /** The commit of what was staged. */
  index: string;
  /** The tree of everything on disk, untracked files too. */
  all: string;
}

async function readStash(git: Git, root: string, stash: string): Promise<Saved> {
  const { tree, parents } = await readCommit(git, root, stash);
  const [head = "", index = "", untracked] = parents;
  if (!untracked) return { head, index, all: tree };
  const r = await git.run(["ls-tree", "-r", "-z", untracked], { cwd: root });
  // `<mode> <type> <oid>\t<path>`, as `update-index --index-info` takes it.
  const entries = splitNul(r.stdout).map((b) => b.toString("utf8"));
  return { head, index, all: await treeWithEntries(git, root, tree, entries) };
}

/**
 * The stash goes on the list, then its files in `cwd` go to what HEAD has. Refused as a whole (`dirty`),
 * with every file as it was, when one of them changed since `makeStash`.
 * quirk: GIT-049
 */
export async function setAside(git: Git, cwd: string, stash: string): Promise<void> {
  const { root } = await locateRepo(git, cwd);
  const s = await readStash(git, root, stash);
  await storeStash(git, root, stash);
  const toDisk = await changedPaths(git, root, s.index, s.all);
  // `read-tree` compares the files with the index, so the index has to say what the stash has.
  await setIndexEntries(git, root, entriesOf(toDisk), { refresh: false });
  try {
    await moveFiles(git, root, s.all, s.head);
  } catch (err) {
    const back = await changedPaths(git, root, s.all, s.index);
    await setIndexEntries(git, root, entriesOf(back)).catch(() => false);
    throw err;
  }
}

export type PutBack =
  /** Every file is as the user had it, on top of what HEAD has now; the stash is gone. */
  | { as: "back" }
  /** With both versions marked in `files`; the stash stays. */
  | { as: "marked"; files: string[] }
  /** HEAD has other changes to the same lines: nothing was written, the stash stays. */
  | { as: "conflict"; files: string[] }
  /** These were changed since, so nothing was written; the stash stays. */
  | { as: "changed"; files: string[] }
  /** Not on the list any more: it's back already, or somebody took it. */
  | { as: "gone" };

/**
 * Puts what `setAside` took away back on top of HEAD, staged as it was, then drops the stash. Whatever
 * can't go back as it was leaves the files alone and the stash on the list. `marks`: write files both
 * changed with both versions in them, as `git stash apply` does. `sure`: this process put the stash on the
 * list, so its changes go back even when somebody took it off since. After a crash at any step it does
 * what is left.
 * quirk: GIT-050
 */
export async function putBack(
  git: Git,
  cwd: string,
  stash: string,
  o: { marks?: boolean; sure?: boolean } = {},
): Promise<PutBack> {
  const { root } = await locateRepo(git, cwd);
  // quirk: PLATFORM-038
  await waitForIndex(git, root);
  if (!o.sure && !(await stashAt(git, root, stash))) return { as: "gone" };
  const head = await readHead(git, root);
  if (!head) return { as: "changed", files: [] };
  const saved = await readStash(git, root, stash);
  const goal = await merged(git, root, head, saved);
  if (goal.conflicts.length > 0 && !(o.marks && goal.writable)) {
    return { as: "conflict", files: goal.conflicts };
  }

  const { headTree, writes } = goal;
  const [took, staging, staged] = await Promise.all([
    changedPaths(git, root, saved.head, saved.all),
    changedPaths(git, root, headTree, goal.index),
    stagedChanges(git, root),
  ]);
  const paths = new Set(namesOf([...took, ...writes, ...staging]));
  const now = await diskTree(git, root, head, [...paths]);
  // Each file is as HEAD has it, or back already. Anything else is an edit made since.
  const left = new Set(namesOf(await changedPaths(git, root, goal.tree, now)));
  const edited = namesOf(await changedPaths(git, root, headTree, now)).filter((p) => left.has(p));
  const fine = new Set([...writes, ...staging].map((c) => `${c.to}\t${c.file}`));
  const restaged = staged
    .filter((c) => paths.has(c.file) && !fine.has(`${c.to}\t${c.file}`))
    .map((c) => c.file);
  const changed = [...new Set([...edited, ...restaged])].sort();
  if (changed.length > 0) return { as: "changed", files: changed };

  const index = await stagedTree(git, root, { head, staged, paths });
  const moves = now !== goal.tree;
  const toNow = entriesOf(await changedPaths(git, root, index, now));
  await setIndexEntries(git, root, toNow, { refresh: !moves });
  try {
    if (moves) await moveFiles(git, root, now, goal.tree);
  } catch (err) {
    const undo = await changedPaths(git, root, now, index);
    await setIndexEntries(git, root, entriesOf(undo)).catch(() => false);
    throw err;
  }
  const toStaged = entriesOf(await changedPaths(git, root, goal.tree, goal.index));
  if (toStaged.length > 0) await setIndexEntries(git, root, toStaged);
  if (goal.conflicts.length > 0) return { as: "marked", files: goal.conflicts };
  // Looked at again rather than trusted: after this the folder has the only copy.
  const after = await diskTree(git, root, head, [...paths]);
  if (after !== goal.tree) {
    return { as: "changed", files: namesOf(await changedPaths(git, root, goal.tree, after)) };
  }
  await dropStash(git, root, stash);
  return { as: "back" };
}

/** The tree and the index `head` ends up with under the saved changes, worked out in memory. */
async function merged(git: Git, root: string, head: string, s: Saved) {
  const headTree = await treeOf(git, root, head);
  // Always the same commit for the same stash, so marks written before a crash are known again.
  const disk = await steadyCommit(git, root, s.all, s.head);
  const m = await mergeTrees(git, root, head, disk);
  const conflicts = new Set(m.conflicts);
  let index = headTree;
  if ((await treeOf(git, root, s.index)) !== (await treeOf(git, root, s.head))) {
    const i = await mergeTrees(git, root, head, s.index);
    for (const p of i.conflicts) conflicts.add(p);
    if (conflicts.size === 0) index = i.tree;
  }
  // Two names that are one file on this disk: writing the second would overwrite the first.
  const writes = await changedPaths(git, root, headTree, m.tree);
  const news = writes.filter(isNew);
  let writable = true;
  if (news.length > 0) {
    const r = await git.run(["ls-tree", "-r", "-z", "--name-only", m.tree], { cwd: root });
    const byName = new Map<string, number>();
    for (const b of splitNul(r.stdout)) {
      const name = fold(b.toString("utf8"));
      byName.set(name, (byName.get(name) ?? 0) + 1);
    }
    for (const c of news) {
      if ((byName.get(fold(c.file)) ?? 0) < 2) continue;
      conflicts.add(c.file);
      writable = false;
    }
  }
  return { headTree, tree: m.tree, writes, index, conflicts: [...conflicts].sort(), writable };
}

function steadyCommit(git: Git, root: string, tree: string, parent: string): Promise<string> {
  const who = { NAME: "Mythra Code", EMAIL: "mythra-code@localhost", DATE: "@0 +0000" };
  const env = Object.fromEntries(
    Object.entries(who).flatMap(([k, v]) => [
      [`GIT_AUTHOR_${k}`, v],
      [`GIT_COMMITTER_${k}`, v],
    ]),
  );
  return git.text(["commit-tree", tree, "-p", parent, "-m", "Your changes"], { cwd: root, env });
}
