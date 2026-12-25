import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { addAll, storing } from "./add-all.ts";
import { indexDigest, knownClean, knownSeed, rememberClean, rememberSeed } from "./clean-index.ts";
import { GitError, isGitError } from "./errors.ts";
import { hasFreshTree, notedTree, treeOfIndex } from "./index-tree.ts";
import { knownPin, rememberPin } from "./known-pin.ts";
import { gitlinks } from "./nested.ts";
import { toGitEnvPath } from "./paths.ts";
import { type HeadLocation, locateHead, type ObjectFormat, type RepoLocation } from "./repo.ts";
import type { Env, Git } from "./run.ts";
import { withScratch } from "./scratch.ts";
import { markSkipped, maybeSparse } from "./sparse.ts";

export const SNAPSHOT_REF_PREFIX = "refs/mythra/snapshots/";
const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/;

// quirk: GIT-018
// Snapshot commits carry a command-local identity; nothing is written to the user's config.
const SNAPSHOT_IDENTITY = {
  GIT_AUTHOR_NAME: "Mythra Code",
  GIT_AUTHOR_EMAIL: "snapshots@mythra.invalid",
  GIT_COMMITTER_NAME: "Mythra Code",
  GIT_COMMITTER_EMAIL: "snapshots@mythra.invalid",
};

/** The three states a snapshot records, as Git object ids. */
export interface CapturedTrees {
  objectFormat: ObjectFormat;
  /** HEAD's commit, or null on an unborn branch. */
  head: string | null;
  /** The user's staged state, or null while the index holds unresolved conflicts. */
  indexTree: string | null;
  /** The working tree: tracked files plus non-ignored untracked files, hashed from disk. */
  tree: string;
  /** With `nested`: the folders in it that are repositories of their own, whose files no tree holds. */
  nested?: string[];
}

export interface Snapshot extends CapturedTrees {
  id: string;
  ref: string;
  commit: string;
  createdAt: number;
  label: string | null;
}

export interface HashOptions {
  /** Only the ids are wanted: the objects the hash makes go to a temporary folder. */
  discard?: boolean;
  /** Also list the repositories inside the checkout. */
  nested?: boolean;
}

export interface CaptureOptions {
  /** Groups refs, e.g. per attempt: `refs/mythra/snapshots/<scope>/<id>`. */
  scope?: string;
  label?: string;
  /**
   * A snapshot of the same state that this process pinned lately, for the same owner (what `scope` has
   * up to its first "."), will do: its ref, id and label are that one's.
   */
  reuse?: boolean;
  /** Also list the repositories inside the checkout. */
  nested?: boolean;
}

function checkSegment(s: string, what: string): void {
  if (!SEGMENT.test(s) || s.endsWith(".lock") || s.includes("..")) {
    throw new GitError("invalid", `Not a usable snapshot ${what}: ${JSON.stringify(s)}`);
  }
}

export function snapshotRef(id: string, scope?: string): string {
  checkSegment(id, "id");
  if (scope !== undefined) checkSegment(scope, "scope");
  return `${SNAPSHOT_REF_PREFIX}${scope === undefined ? "" : `${scope}/`}${id}`;
}

/**
 * An object store that goes away with `tmp`, reading everything else from the repository's own.
 * quirk: GIT-030
 */
async function scratchObjects(tmp: string, loc: RepoLocation) {
  const dir = path.join(tmp, "objects");
  await mkdir(dir);
  // Quoted, because the list's separator (`;` or `:`) may be part of the path.
  const real = JSON.stringify(toGitEnvPath(path.join(loc.commonDir, "objects")));
  return { GIT_OBJECT_DIRECTORY: toGitEnvPath(dir), GIT_ALTERNATE_OBJECT_DIRECTORIES: real };
}

/** The tree of an index with this content when the repository has it already, or null: Git has to write it. */
async function storedTree(loc: HeadLocation, content: Buffer): Promise<string | null> {
  const tree = treeOfIndex(content, loc.objectFormat);
  if (tree === null || tree === loc.headTree) return tree;
  return (await hasFreshTree(loc.commonDir, tree)) ? tree : null;
}

/** The tree of an index with this content, or null while it has unmerged entries. */
async function stagedTree(
  git: Git,
  loc: HeadLocation,
  copy: string,
  content: Buffer | null,
  objects: Env,
): Promise<string | null> {
  const tree = content && (await storedTree(loc, content));
  if (tree) return tree;
  const cwd = loc.root;
  // A copy, so even write-tree's cache-tree update lands in the copy, not the user's index.
  if (content) await writeFile(copy, content);
  const env = { ...objects, GIT_INDEX_FILE: toGitEnvPath(copy) };
  return storing(() => git.text(["write-tree"], { cwd, env })).catch((e: unknown) => {
    if (isGitError(e, "git-failed")) return null;
    throw e;
  });
}

/**
 * Hash HEAD, the index and the working tree without touching any of them.
 *
 * quirk: GIT-001
 * The working tree is hashed into a *fresh* temporary index (never seeded from the real index's
 * stat cache), so a same-size rewrite with a restored mtime is still seen. The user's index is
 * only ever copied and read.
 * quirk: GIT-011
 * `add -A` leaves ignored files out; restore never cleans, so ignored files are never touched.
 * quirk: GIT-024
 * Runs with the repository's own autocrlf/eol/filemode settings, so trees match what Git sees.
 */
export function captureTrees(
  git: Git,
  loc: HeadLocation,
  o: HashOptions = {},
): Promise<CapturedTrees> {
  const { root: cwd, head } = loc;
  return withScratch(async (tmp) => {
    const objects = o.discard ? await scratchObjects(tmp, loc) : {};
    const work = path.join(tmp, "work.index");
    const env = { ...objects, GIT_INDEX_FILE: toGitEnvPath(work) };
    const content = await readFile(loc.indexFile).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return null; // no index file means an empty index
      throw e;
    });
    const digest = content && indexDigest(content);
    const seen = digest !== null && knownClean(loc.indexFile, digest, loc.headTree);
    const clean =
      seen ||
      (content !== null &&
        loc.headTree !== null &&
        notedTree(content, loc.objectFormat) === loc.headTree);
    const indexTree = clean
      ? loc.headTree
      : await stagedTree(git, loc, path.join(tmp, "staged.index"), content, objects);
    if (!seen && digest !== null && indexTree !== null && indexTree === loc.headTree) {
      rememberClean(loc.indexFile, digest, indexTree);
    }
    const seedTree = indexTree ?? loc.headTree;
    const seed = seedTree === null ? null : knownSeed(loc.commonDir, seedTree);
    if (seed) await writeFile(work, seed);
    else {
      // read-tree from a tree object records no stat data, so `add` re-hashes every file. One whole
      // file in the plain format, whatever the user's config says: it may be used again, and `gitlinks`
      // reads it.
      const read = ["-c", "core.splitIndex=false", "-c", "index.version=2", "read-tree"];
      const from = seedTree ?? head;
      await git.run([...read, ...(from ? [from] : ["--empty"])], { cwd, env });
      if (seedTree !== null) rememberSeed(loc.commonDir, seedTree, await readFile(work));
    }
    const sparse = indexTree !== null && maybeSparse(loc);
    if (sparse) await markSkipped(git, { cwd, staged: {}, work: env });
    // When nothing changes, the files are exactly what the index was filled with, whose tree is known.
    const { changed, unborn } = await addAll(git, { cwd, env, sparse });
    const filled = changed || seedTree === null || o.nested ? await readFile(work) : null;
    let tree = changed ? null : seedTree;
    if (tree === null && filled) {
      // For the id alone nobody has to write the tree.
      tree = o.discard ? treeOfIndex(filled, loc.objectFormat) : await storedTree(loc, filled);
    }
    tree ??= await storing(() => git.text(["write-tree"], { cwd, env }));
    const trees = { objectFormat: loc.objectFormat, head, indexTree, tree };
    if (!o.nested || !filled) return trees;
    return { ...trees, nested: [...gitlinks(filled, loc.objectFormat), ...unborn] };
  });
}

/** Capture a snapshot and pin it under a private ref. HEAD, the index and the files are untouched. */
export async function captureSnapshot(
  git: Git,
  at: string,
  o: CaptureOptions = {},
): Promise<Snapshot> {
  const loc = await locateHead(git, at);
  const id = `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  const ref = snapshotRef(id, o.scope);
  const { nested, ...trees } = await captureTrees(git, loc, { nested: o.nested === true });
  const inside = nested ? { nested } : {};
  const pinned = o.reuse ? await knownPin(loc, o.scope, trees) : null;
  if (pinned) return { ...pinned, objectFormat: loc.objectFormat, ...inside };
  const cwd = loc.root;
  const env = SNAPSHOT_IDENTITY;
  const headParent = trees.head ? ["-p", trees.head] : [];

  // The index tree gets its own commit so it stays reachable from the ref, unless it already is:
  // with nothing staged it's HEAD's own tree, and with everything staged the snapshot's.
  let indexCommit: string | null = null;
  if (trees.indexTree && trees.indexTree !== loc.headTree && trees.indexTree !== trees.tree) {
    indexCommit = await git.text(
      ["commit-tree", "--no-gpg-sign", trees.indexTree, ...headParent, "-m", `mythra index ${id}`],
      { cwd, env },
    );
  }
  const message = [
    `mythra snapshot ${id}`,
    "",
    `Mythra-Head: ${trees.head ?? "none"}`,
    `Mythra-Index: ${trees.indexTree ?? "conflicted"}`,
    ...(o.label ? [`Mythra-Label: ${o.label.replace(/[\r\n]+/g, " ")}`] : []),
    "",
  ].join("\n");
  const indexParent = indexCommit ? ["-p", indexCommit] : [];
  const commit = await git.text(
    ["commit-tree", "--no-gpg-sign", trees.tree, ...headParent, ...indexParent, "-F", "-"],
    { cwd, env, input: message },
  );
  // An empty old value: create only, never overwrite.
  await git.run(["update-ref", "-m", "mythra snapshot", ref, commit, ""], { cwd });
  const snapshot = { ...trees, id, ref, commit, createdAt: Date.now(), label: o.label ?? null };
  rememberPin(loc, o.scope, snapshot);
  return { ...snapshot, ...inside };
}

/**
 * A stable identity for a snapshot's content. Check results are bound to it; a result whose
 * identity differs from the current tree's is stale.
 */
export function treeIdentity(t: Pick<CapturedTrees, "objectFormat" | "tree">): string {
  return `${t.objectFormat}:${t.tree}`;
}

/** The tree on disk now, by its id alone: nothing is written to the repository. */
export async function hashTree(git: Git, at: string): Promise<string> {
  return (await captureTrees(git, await locateHead(git, at), { discard: true })).tree;
}
