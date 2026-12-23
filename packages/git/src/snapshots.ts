import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { indexDigest, knownClean, knownSeed, rememberClean, rememberSeed } from "./clean-index.ts";
import { GitError, isGitError } from "./errors.ts";
import { knownPin, rememberPin } from "./known-pin.ts";
import { toGitEnvPath } from "./paths.ts";
import {
  type HeadLocation,
  locateHead,
  locateRepo,
  type ObjectFormat,
  type RepoLocation,
} from "./repo.ts";
import type { Env, Git } from "./run.ts";
import { withScratch } from "./scratch.ts";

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

/** What Git for Windows says when another process is just storing the same object. */
const OBJECT_BUSY = /unable to write file \S*objects[\\/]\S+: Permission denied/;

/**
 * Runs a Git command that only adds objects, and runs it again when it met another one storing the
 * same new file at that moment. What the other has stored is skipped then, so each try gets further.
 * quirk: GIT-033
 */
async function storing<T>(run: () => Promise<T>): Promise<T> {
  for (let again = 5; ; again--) {
    try {
      return await run();
    } catch (e) {
      if (again === 0 || !isGitError(e) || !OBJECT_BUSY.test(e.stderr)) throw e;
      await sleep(20 + Math.random() * 60);
    }
  }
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

/** The tree of an index with this content, or null while it has unmerged entries. */
async function stagedTree(
  git: Git,
  cwd: string,
  copy: string,
  content: Uint8Array | null,
  objects: Env,
): Promise<string | null> {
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
    const clean = digest !== null && knownClean(loc.indexFile, digest, loc.headTree);
    const indexTree = clean
      ? loc.headTree
      : await stagedTree(git, cwd, path.join(tmp, "staged.index"), content, objects);
    if (!clean && digest !== null && indexTree !== null && indexTree === loc.headTree) {
      rememberClean(loc.indexFile, digest, indexTree);
    }
    const seedTree = indexTree ?? loc.headTree;
    const seed = seedTree === null ? null : knownSeed(loc.commonDir, seedTree);
    if (seed) await writeFile(work, seed);
    else {
      // read-tree from a tree object records no stat data, so `add` re-hashes every file. One whole
      // file, whatever the user's config says, as it may be used again.
      const read = ["-c", "core.splitIndex=false", "read-tree"];
      const from = seedTree ?? head;
      await git.run([...read, ...(from ? [from] : ["--empty"])], { cwd, env });
      if (seedTree !== null) rememberSeed(loc.commonDir, seedTree, await readFile(work));
    }
    // `-v` names each entry it sets or removes. When it names none, the files are exactly what the
    // index was filled with, whose tree is known.
    const args = ["add", "-A", "-v", "--", "."];
    const run = { cwd, env, maxOutputBytes: Number.MAX_SAFE_INTEGER };
    const changed = (await storing(() => git.run(args, run))).stdout.length > 0;
    const tree =
      changed || seedTree === null
        ? await storing(() => git.text(["write-tree"], { cwd, env }))
        : seedTree;
    return { objectFormat: loc.objectFormat, head, indexTree, tree };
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
  const trees = await captureTrees(git, loc);
  const pinned = o.reuse ? await knownPin(loc, o.scope, trees) : null;
  if (pinned) return { ...pinned, objectFormat: loc.objectFormat };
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
  return snapshot;
}

/** Read a snapshot back from its id (with scope) or full ref. */
export async function loadSnapshot(
  git: Git,
  at: string,
  idOrRef: string,
  scope?: string,
): Promise<Snapshot> {
  const loc = await locateRepo(git, at);
  const ref = idOrRef.startsWith(SNAPSHOT_REF_PREFIX) ? idOrRef : snapshotRef(idOrRef, scope);
  const r = await git.run(["rev-parse", "-q", "--verify", `${ref}^{commit}`], {
    cwd: loc.root,
    okCodes: [0, 1],
  });
  if (r.code !== 0) throw new GitError("not-found", `No snapshot at ${ref}`);
  const commit = r.stdout.toString("utf8").trim();
  const body = await git.text(["cat-file", "commit", commit], { cwd: loc.root });
  const tree = /^tree (\S+)$/m.exec(body)?.[1];
  const time = /^committer .* (\d+) [+-]\d{4}$/m.exec(body)?.[1];
  const headField = /^Mythra-Head: (\S+)$/m.exec(body)?.[1];
  const indexField = /^Mythra-Index: (\S+)$/m.exec(body)?.[1];
  if (!tree || !time || !headField || !indexField) {
    throw new GitError("invalid", `${ref} isn't a Mythra snapshot`);
  }
  return {
    objectFormat: loc.objectFormat,
    id: ref.slice(ref.lastIndexOf("/") + 1),
    ref,
    commit,
    tree,
    head: headField === "none" ? null : headField,
    indexTree: indexField === "conflicted" ? null : indexField,
    createdAt: Number(time) * 1000,
    label: /^Mythra-Label: (.*)$/m.exec(body)?.[1] ?? null,
  };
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

/** The identity of what's on disk now, without creating a ref. */
export async function currentTreeIdentity(git: Git, at: string): Promise<string> {
  return treeIdentity(await captureTrees(git, await locateHead(git, at), { discard: true }));
}
