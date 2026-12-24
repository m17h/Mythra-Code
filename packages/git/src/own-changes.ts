// The user's own uncommitted changes in a folder a branch move is about to update (Land): which of
// them are in the way, found before anything runs, and the trees that hold exactly those files, as
// they are on disk and as they are staged. Detection only reads. The trees are objects, made through an
// index of Mythra's own, so neither the files nor the user's index change here.
import { existsSync } from "node:fs";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { storing } from "./add-all.ts";
import { configEnv } from "./git-config-env.ts";
import { type ChangedPath, changedPaths, indexEntry, treeWithEntries } from "./keep.ts";
import { treeOf } from "./land.ts";
import { type StatusEntry, splitNul } from "./parse.ts";
import { toGitEnvPath } from "./paths.ts";
import { locateRepo, readStatus } from "./repo.ts";
import type { Git } from "./run.ts";
import { withScratch } from "./scratch.ts";

/** `untracked`: Git doesn't have it yet. `ignored`: it's told not to, and shows it nowhere. */
export type OwnChangeKind = "edited" | "deleted" | "untracked" | "ignored";

export interface OwnChange {
  path: string;
  kind: OwnChangeKind;
}

export interface OwnChanges {
  /** What the move would write over, or Git would refuse over. */
  inTheWay: OwnChange[];
  /** Every other uncommitted path: the move leaves them as they are. */
  others: string[];
  /** Why these can't be committed or set aside: a merge half done, or a repository in the way. */
  stuck: { as: "merging" } | { as: "repository"; path: string } | null;
}

/** Windows and macOS see `Notes.txt` and `notes.txt` as one file. */
const ONE_CASE = process.platform === "win32" || process.platform === "darwin";
export const fold = (p: string): string => (ONE_CASE ? p.toLowerCase() : p);

const gone = (c: ChangedPath) => /^0+ /.test(c.to);
const added = (c: ChangedPath) => /^0+ /.test(c.from);

function parents(p: string): string[] {
  const parts = p.split("/");
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

function kindOf(e: StatusEntry): OwnChangeKind {
  if (e.index === "?") return "untracked";
  return e.worktree === "D" || (e.index === "D" && e.worktree === " ") ? "deleted" : "edited";
}

/**
 * The user's uncommitted changes in the folder at `cwd`, against moving it from `head` to `to` (a commit
 * or a tree). Reads only.
 * quirk: GIT-048
 */
export async function ownChanges(
  git: Git,
  cwd: string,
  o: { head: string; to: string },
): Promise<OwnChanges> {
  const { root, gitDir } = await locateRepo(git, cwd);
  const [moves, status] = await Promise.all([
    changedPaths(git, root, o.head, o.to),
    readStatus(git, root),
  ]);
  const at = new Map(moves.map((c) => [fold(c.file), c]));
  // Folders the move writes something in.
  const into = new Set(
    moves.filter((c) => !gone(c)).flatMap((c) => parents(c.file).map((p) => fold(p))),
  );
  const written = (p: string) => {
    const c = at.get(fold(p));
    return c !== undefined && !gone(c);
  };
  const hit = (p: string, kind: OwnChangeKind) =>
    kind === "deleted"
      ? written(p)
      : at.has(fold(p)) || into.has(fold(p)) || parents(p).some(written);

  const inTheWay = new Map<string, OwnChange>();
  const others = new Set<string>();
  let stuck: OwnChanges["stuck"] = null;
  for (const e of status) {
    if (UNMERGED.has(e.index + e.worktree)) stuck = { as: "merging" };
    const p = e.path.replace(/\/$/, "");
    const kind = kindOf(e);
    if (!hit(p, kind)) {
      others.add(p);
      continue;
    }
    // `git status` names a folder only when it's a repository of its own.
    if (p !== e.path) stuck ??= { as: "repository", path: p };
    inTheWay.set(p, { path: p, kind });
  }
  for (const p of await ignoredInTheWay(git, root, moves, at)) {
    if (!inTheWay.has(p) && !others.has(p)) inTheWay.set(p, { path: p, kind: "ignored" });
  }
  const half = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"];
  if (half.some((name) => existsSync(path.join(gitDir, name)))) stuck = { as: "merging" };
  return {
    inTheWay: [...inTheWay.values()].sort((a, b) => (a.path < b.path ? -1 : 1)),
    others: [...others].filter((p) => !inTheWay.has(p)).sort(),
    stuck,
  };
}

/** Files on disk where the move adds one, which Git doesn't have: `git status` doesn't show ignored ones. */
async function ignoredInTheWay(
  git: Git,
  root: string,
  moves: readonly ChangedPath[],
  at: ReadonlyMap<string, ChangedPath>,
): Promise<string[]> {
  const look = (p: string) => lstat(path.join(root, p)).catch(() => null);
  const adds = moves.filter((c) => added(c) && !gone(c)).map((c) => c.file);
  const found: string[] = [];
  const folders: string[] = [];
  for (const p of adds) {
    const seen = await look(p);
    if (seen?.isDirectory()) folders.push(p);
    else if (seen) found.push(p);
  }
  // A file where the move needs a folder; one that Git has goes with the move itself.
  for (const p of new Set(adds.flatMap(parents))) {
    if (at.has(fold(p))) continue;
    const seen = await look(p);
    if (seen && !seen.isDirectory()) found.push(p);
  }
  if (folders.length > 0) {
    const args = ["ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--"];
    const r = await git.run([...args, ...folders], { cwd: root });
    found.push(...splitNul(r.stdout).map((b) => b.toString("utf8")));
  }
  return found;
}

/** `onto`'s tree with `paths` as they are on disk in `root` (gone when they aren't there). */
export function diskTree(
  git: Git,
  root: string,
  onto: string,
  paths: readonly string[],
): Promise<string> {
  return withScratch(async (tmp) => {
    // The user's `core.safecrlf` may refuse a file for a commit; here it would only stop the copy.
    const env = {
      ...configEnv([["core.safecrlf", "false"]]),
      GIT_INDEX_FILE: toGitEnvPath(path.join(tmp, "own.index")),
    };
    await git.run(["read-tree", onto], { cwd: root, env });
    if (paths.length > 0) {
      const input = `${[...paths].sort().join("\0")}\0`;
      const args = ["update-index", "--add", "--remove", "--replace", "-z", "--stdin"];
      await storing(() => git.run(args, { cwd: root, env, input }));
    }
    return git.text(["write-tree"], { cwd: root, env });
  });
}

/** HEAD's tree with `paths` as the user's index has them; `staged`: that index's changes (`stagedChanges`). */
export async function stagedTree(
  git: Git,
  root: string,
  o: { head: string; staged: readonly ChangedPath[]; paths: ReadonlySet<string> },
): Promise<string> {
  const staged = o.staged.filter((c) => o.paths.has(c.file));
  if (staged.length === 0) return treeOf(git, root, o.head);
  return treeWithEntries(git, root, o.head, entriesOf(staged));
}

/** Index entries for these changes, removals first: a file can take the place of a folder. */
export const entriesOf = (changes: readonly ChangedPath[]): string[] =>
  [...changes].sort((a, b) => Number(gone(b)) - Number(gone(a))).map(indexEntry);
