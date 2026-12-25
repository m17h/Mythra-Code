// What Git already said of a checkout: where its repository is, and which tree a commit has. Nearly
// every command here starts by asking both, on Windows each time a process of 25 to 60 ms, and the
// answer is the same for as long as the checkout exists. Git answers once; from then on a look at
// the few files that could change the answer is enough. Whatever isn't plain in them is left to Git:
// these functions return null, and the caller asks it.
import { createHash } from "node:crypto";
import { lstat, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { inflate } from "node:zlib";
import { normalizePath, samePath } from "./paths.ts";

export type ObjectFormat = "sha1" | "sha256";

export interface RepoLocation {
  /** Top of the working tree that contains the inspected path. */
  root: string;
  /** This worktree's own git dir (`.git`, or `.git/worktrees/<name>` for a linked worktree). */
  gitDir: string;
  /**
   * The repository shared by all its worktrees. Key the engine's Git mutation lock by this.
   * quirk: GIT-008
   */
  commonDir: string;
  /** This worktree's index file (only ever read by this package). */
  indexFile: string;
  objectFormat: ObjectFormat;
}

interface Known {
  location: RepoLocation;
  /** The state of the files the location depends on. */
  mark: string;
}

const MAX_CHECKOUTS = 256;
const MAX_COMMITS = 4096;
const MAX_COMMIT_BYTES = 1024 * 1024;
const inflated = promisify(inflate);

/** By the checkout's top folder. */
const checkouts = new Map<string, Known>();
/** The tree of a commit, which never changes, by repository. */
const trees = new Map<string, string>();

function keep<T>(map: Map<string, T>, key: string, value: T, max: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value as string);
}

/** Which version of a file this is: Git replaces its files, so a new one has another identity. */
async function fileMark(file: string): Promise<string> {
  try {
    const s = await stat(file, { bigint: true });
    return `${s.ino}:${s.size}:${s.mtimeNs}`;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "none";
    throw err;
  }
}

/** Changes when `root` becomes another repository's checkout, or its repository's config changes. */
async function markOf({ root, gitDir, commonDir }: RepoLocation): Promise<string | null> {
  try {
    const dotGit = path.join(root, ".git");
    const s = await lstat(dotGit, { bigint: true });
    if (!s.isDirectory() && !s.isFile()) return null;
    return JSON.stringify([
      s.isFile() ? await readFile(dotGit, "utf8") : `${s.ino}:${s.birthtimeNs}`,
      ...(await Promise.all([
        fileMark(path.join(commonDir, "config")),
        fileMark(path.join(gitDir, "config.worktree")),
      ])),
    ]);
  } catch {
    return null;
  }
}

/** Only for the top of a checkout: a folder inside it may become a repository of its own. */
export async function rememberLocation(at: string, location: RepoLocation): Promise<void> {
  if (!samePath(at, location.root)) return;
  const mark = await markOf(location);
  if (mark !== null) keep(checkouts, location.root, { location, mark }, MAX_CHECKOUTS);
}

/**
 * A worktree Git just made of `repo`'s repository: its own `.git` file says the rest. When it doesn't,
 * nothing is remembered, and Git is asked as for any other folder.
 */
export async function rememberWorktree(repo: RepoLocation, root: string): Promise<void> {
  const dotGit = await readFile(path.join(root, ".git"), "utf8").catch(() => "");
  const named = /^gitdir: (.+?)\r?\n?$/.exec(dotGit)?.[1];
  if (!named) return;
  const gitDir = normalizePath(path.resolve(root, named));
  if (!samePath(path.dirname(gitDir), path.join(repo.commonDir, "worktrees"))) return;
  await rememberLocation(root, { ...repo, root, gitDir, indexFile: path.join(gitDir, "index") });
}

export async function knownLocation(at: string): Promise<RepoLocation | null> {
  const known = checkouts.get(at);
  if (!known) return null;
  if ((await markOf(known.location)) === known.mark) return { ...known.location };
  checkouts.delete(at);
  return null;
}

const commitKey = (loc: RepoLocation, commit: string) => `${loc.commonDir}\0${commit}`;

export function rememberTree(loc: RepoLocation, commit: string, tree: string): void {
  keep(trees, commitKey(loc, commit), tree, MAX_COMMITS);
}

export function knownTree(loc: RepoLocation, commit: string): string | null {
  return trees.get(commitKey(loc, commit)) ?? null;
}

const OBJECT_ID = /^([0-9a-f]{40}|[0-9a-f]{64})\s*$/;

/** The commit a branch is at, "none" when there's no such branch, or null when Git has to say. */
async function branchCommit(loc: RepoLocation, ref: string): Promise<string | null> {
  try {
    return OBJECT_ID.exec(await readFile(path.join(loc.commonDir, ref), "utf8"))?.[1] ?? null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return null;
  }
  // Git packs a ref before it deletes the ref's own file, so one that isn't here either isn't there.
  try {
    const packed = await readFile(path.join(loc.commonDir, "packed-refs"), "utf8");
    // Found without taking it apart: a big project has thousands, and this is read before every command.
    const at = packed.indexOf(` ${ref}\n`);
    if (at < 0) return "none";
    return OBJECT_ID.exec(packed.slice(packed.lastIndexOf("\n", at) + 1, at))?.[1] ?? null;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? "none" : null;
  }
}

/**
 * What a commit says, read from its own file: one just made (the agent's, the user's or Mythra's) is
 * always in one. Null when it's packed, or isn't what its name says.
 */
export async function newCommit(loc: RepoLocation, commit: string): Promise<string | null> {
  try {
    const file = path.join(loc.commonDir, "objects", commit.slice(0, 2), commit.slice(2));
    const object = await inflated(await readFile(file), { maxOutputLength: MAX_COMMIT_BYTES });
    if (createHash(loc.objectFormat).update(object).digest("hex") !== commit) return null;
    const head = /^commit \d+\0/.exec(object.toString("latin1", 0, 32))?.[0];
    return head ? object.toString("utf8", head.length) : null;
  } catch {
    return null;
  }
}

/** The tree of a commit nobody asked about before. */
async function newCommitTree(loc: RepoLocation, commit: string): Promise<string | null> {
  const tree = /^tree ([0-9a-f]+)\n/.exec((await newCommit(loc, commit)) ?? "")?.[1];
  if (tree) rememberTree(loc, commit, tree);
  return tree ?? null;
}

export interface KnownHead {
  /** HEAD's commit and that commit's tree; both null on an unborn branch. */
  head: string | null;
  headTree: string | null;
  /** Full ref HEAD points at, or null when detached. */
  branch: string | null;
}

/** HEAD as it is now, when it's at a commit seen before or just made (or at none yet). */
export async function knownHead(loc: RepoLocation): Promise<KnownHead | null> {
  const text = await readFile(path.join(loc.gitDir, "HEAD"), "utf8").catch(() => "");
  // A repository that keeps its refs in tables (`reftable`) has `refs/heads/.invalid` here.
  const branch = /^ref: (refs\/heads\/[^.\s]\S*)\s*$/.exec(text)?.[1] ?? null;
  const head = branch ? await branchCommit(loc, branch) : (OBJECT_ID.exec(text)?.[1] ?? null);
  if (head === null) return null;
  if (head === "none") return { head: null, headTree: null, branch };
  const headTree = trees.get(commitKey(loc, head)) ?? (await newCommitTree(loc, head));
  return headTree === null ? null : { head, headTree, branch };
}

/** The commit `ref` (`refs/heads/...`) is at, when that's one seen before. */
export async function knownBranchTip(loc: RepoLocation, ref: string): Promise<string | null> {
  if (!/^refs\/heads\/[^.\s~^:@{}\\?*[]+$/.test(ref) || ref.includes("..")) return null;
  const commit = await branchCommit(loc, ref);
  return commit && trees.has(commitKey(loc, commit)) ? commit : null;
}
