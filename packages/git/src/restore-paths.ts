// Undo this turn (decisions/0010): chosen paths of a checkout's working tree are set, in place, as
// another tree has them. Only those paths change. HEAD, the user's index, every other file and every
// ignored file are left alone, and nothing runs `git clean` or `reset --hard`. The paths are
// re-hashed from disk right before anything is written and again afterwards.
import type { Dirent, Stats } from "node:fs";
import { lstat, readdir, rm, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import type { FileStatus } from "./diffs.ts";
import { GitError } from "./errors.ts";
import { configEnv } from "./git-config-env.ts";
import { setIndexEntries } from "./keep.ts";
import { splitNul } from "./parse.ts";
import { toGitEnvPath } from "./paths.ts";
import { locateRepo, readHead } from "./repo.ts";
import { CHECKOUT_TIMEOUT_MS, type Git } from "./run.ts";
import { withScratch } from "./scratch.ts";
import { rawTreeDiff } from "./tree-diff.ts";

/** One path that differs between two trees. A rename is a deletion plus an addition. */
export interface TreeChange {
  path: string;
  status: FileStatus;
  /** Octal modes as Git prints them; all zeros on the side that doesn't have the path. */
  oldMode: string;
  newMode: string;
  oldOid: string;
  newOid: string;
}

export interface RestorePathsOptions {
  /** What the listed paths hold on disk now: a safety tree taken just before (GIT-011). */
  from: string;
  /** The tree the listed paths are taken from. */
  to: string;
  /** Repository-relative paths, spelled as Git spells them. Paths the trees agree on are skipped. */
  paths: Iterable<string>;
}

export interface RestoredPaths {
  /** `from` with the listed paths as `to` has them: what the checkout now holds. */
  tree: string;
  /** What changed on disk, from `from` to `to`. */
  changes: TreeChange[];
  /** Submodules, which are left alone. */
  skipped: string[];
}

type Side = "old" | "new";
const NONE = /^0+$/;
const GITLINK = "160000";
const STATUS: Record<string, FileStatus> = {
  A: "added",
  M: "modified",
  D: "deleted",
  T: "type-changed",
};

/** Every path that differs between two trees, with modes and blobs, renames not paired. */
export async function treeChanges(
  git: Git,
  cwd: string,
  from: string,
  to: string,
): Promise<TreeChange[]> {
  if (from === to) return [];
  const parts = splitNul(await rawTreeDiff(git, cwd, from, to));
  const changes: TreeChange[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const header = (parts[i] as Buffer).toString("utf8").slice(1);
    const [oldMode = "", newMode = "", oldOid = "", newOid = "", code = ""] = header.split(" ");
    const status = STATUS[code.charAt(0)] ?? "unknown";
    const file = (parts[i + 1] as Buffer).toString("utf8");
    changes.push({ path: file, status, oldMode, newMode, oldOid, newOid });
  }
  return changes;
}

/** Paths whose staged content differs from HEAD (every staged path on an unborn branch). */
export async function stagedPaths(git: Git, at: string): Promise<string[]> {
  const { root: cwd } = await locateRepo(git, at);
  const head = await readHead(git, cwd);
  const r = head
    ? await git.run(["diff-index", "--cached", "-z", "--no-renames", "--name-only", head], { cwd })
    : await git.run(["ls-files", "-z", "--cached"], { cwd });
  return splitNul(r.stdout).map((b) => b.toString("utf8"));
}

/**
 * Set the listed paths in the checkout at `at` as `to` has them, provided they still hold what
 * `from` has. Throws `dirty` when one changed since `from` and `invalid` when something stands in
 * the way; nothing is written then. When writing fails partway, the paths are put back as `from`
 * had them and the error is thrown again; `restore-partial` means even that didn't finish.
 */
export async function restorePaths(
  git: Git,
  at: string,
  o: RestorePathsOptions,
): Promise<RestoredPaths> {
  const { root: cwd } = await locateRepo(git, at);
  const wanted = new Set(o.paths);
  for (const p of wanted) checkPath(p);
  const all = (await treeChanges(git, cwd, o.from, o.to)).filter((c) => wanted.has(c.path));
  const sub = (c: TreeChange) => c.oldMode === GITLINK || c.newMode === GITLINK;
  const changes = all.filter((c) => !sub(c));
  const skipped = all.filter(sub).map((c) => c.path);
  if (changes.length === 0) return { tree: o.from, changes, skipped };

  return withScratch(async (tmp) => {
    const target = await withChanges(git, cwd, tmp, o.from, changes);
    // quirk: GIT-011
    // Re-verify the source immediately before writing: an editor may have saved since `from`.
    const moved = await differsOnDisk(git, cwd, tmp, o.from, changes, "old");
    if (moved.length > 0) {
      throw new GitError("dirty", `Changed since the safety snapshot: ${names(moved)}`);
    }
    await checkInTheWay(cwd, changes, "new");
    try {
      await apply(git, cwd, tmp, o.to, changes, "new");
      const off = await differsOnDisk(git, cwd, tmp, target, changes, "new");
      if (off.length > 0) {
        throw new GitError("restore-mismatch", `Files don't match after restoring: ${names(off)}`);
      }
    } catch (err) {
      await putBack(git, cwd, tmp, o.from, changes, err);
      throw err;
    }
    await freshStats(git, cwd, changes);
    return { tree: target, changes, skipped };
  });
}

/**
 * quirk: GIT-055
 * Where Git writes other line endings than the file had, its size is no longer the one in the index, and
 * Git then calls it modified without reading it, whatever `--refresh` says. So the entries that are
 * exactly what was restored are set again, as they are, which makes Git look. What's staged stays
 * staged. A failure only leaves such a file listed as modified.
 */
async function freshStats(git: Git, cwd: string, changes: TreeChange[]): Promise<void> {
  const restored = new Map(changes.filter((c) => !absentOn(c, "new")).map((c) => [c.path, c]));
  if (restored.size === 0) return;
  try {
    const off = await git.run(["diff-files", "-z", "--name-only"], { cwd });
    const listed = new Set(splitNul(off.stdout).map((b) => b.toString("utf8")));
    if (![...restored.keys()].some((p) => listed.has(p))) return;
    const staged = splitNul((await git.run(["ls-files", "-s", "-z"], { cwd })).stdout);
    const same = staged.flatMap((b) => {
      const [, mode, oid, stage, file = ""] =
        /^(\d+) (\w+) (\d)\t(.*)$/s.exec(b.toString("utf8")) ?? [];
      const c = listed.has(file) && stage === "0" ? restored.get(file) : undefined;
      return c && c.newMode === mode && c.newOid === oid ? [`${mode} ${oid}\t${file}`] : [];
    });
    if (same.length > 0) await setIndexEntries(git, cwd, same);
  } catch {
    // The files are right either way.
  }
}

/** After a failed write: the paths go back as `from` had them, or `restore-partial` is thrown. */
async function putBack(
  git: Git,
  cwd: string,
  tmp: string,
  from: string,
  changes: TreeChange[],
  cause: unknown,
): Promise<void> {
  const left = await checkInTheWay(cwd, changes, "old")
    .then(() => apply(git, cwd, tmp, from, changes, "old"))
    .then(() => differsOnDisk(git, cwd, tmp, from, changes, "old"))
    .catch(() => null);
  if (left !== null && left.length === 0) return;
  const why = cause instanceof Error ? cause.message : String(cause);
  throw new GitError(
    "restore-partial",
    `Restoring stopped partway (${why}), and putting the files back didn't finish either`,
    { cause },
  );
}

/** Deletions first, so a file can replace a folder and a folder a file; then Git writes the rest. */
async function apply(
  git: Git,
  cwd: string,
  tmp: string,
  tree: string,
  changes: TreeChange[],
  side: Side,
): Promise<void> {
  const gone = changes.filter((c) => absentOn(c, side)).map((c) => c.path);
  const put = changes.filter((c) => !absentOn(c, side)).map((c) => c.path);
  for (const p of gone) {
    const file = full(cwd, p);
    const st = await lstatOrNull(file);
    if (st?.isDirectory()) throw new GitError("invalid", `${p} is a folder, not a file`);
    if (st) await unlink(file);
  }
  await pruneEmptyFolders(cwd, gone);
  if (put.length === 0) return;
  const env = { GIT_INDEX_FILE: toGitEnvPath(path.join(tmp, `${side}.index`)) };
  await git.run(["read-tree", tree], { cwd, env });
  // quirk: GIT-013
  // Git writes each file, link and mode itself, with the repository's own line-ending settings.
  await git.run(["checkout-index", "-f", "-z", "--stdin"], {
    cwd,
    env,
    input: nul(put),
    timeoutMs: CHECKOUT_TIMEOUT_MS,
  });
}

/**
 * quirk: GIT-011
 * Checked right before writing. A link where a folder should be could send writes outside the
 * checkout, and Git's forced checkout deletes a whole folder in a file's way, ignored files and
 * all. So nothing may stand in the way except paths this restore removes itself.
 */
async function checkInTheWay(cwd: string, changes: TreeChange[], side: Side): Promise<void> {
  const removed = new Set(changes.filter((c) => absentOn(c, side)).map((c) => c.path));
  const seen = new Map<string, Stats | null>();
  const stat = async (rel: string) => {
    if (!seen.has(rel)) seen.set(rel, await lstatOrNull(full(cwd, rel)));
    return seen.get(rel) ?? null;
  };
  const blocked = new Set<string>();
  for (const c of changes) {
    const parts = c.path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      const st = await stat(dir);
      if (!st) break;
      if (st.isDirectory()) continue;
      if (!removed.has(dir)) blocked.add(dir);
      break;
    }
    const st = await stat(c.path);
    if (!st?.isDirectory()) continue;
    if (removed.has(c.path) || !(await holdsOnly(cwd, c.path, removed))) blocked.add(c.path);
  }
  if (blocked.size > 0) {
    throw new GitError("invalid", `Something is in the way: ${names([...blocked])}`);
  }
}

/** True when every file under the folder is one this restore removes (empty folders aside). */
async function holdsOnly(cwd: string, dir: string, removed: Set<string>): Promise<boolean> {
  const entries = await readdir(full(cwd, dir), { withFileTypes: true }).catch(() => null);
  if (!entries) return false;
  for (const e of entries) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory() ? !(await holdsOnly(cwd, rel, removed)) : !removed.has(rel)) return false;
  }
  return true;
}

/** Folders left empty by removed files go too, deepest first, as Git's own checkout does. */
async function pruneEmptyFolders(cwd: string, removed: string[]): Promise<void> {
  const dirs = new Set<string>();
  for (const p of removed) for (let d = parentOf(p); d; d = parentOf(d)) dirs.add(d);
  const deepestFirst = [...dirs].sort((a, b) => b.split("/").length - a.split("/").length);
  for (const d of deepestFirst) {
    const st = await lstatOrNull(full(cwd, d));
    // A link is never removed here, and rmdir refuses a folder that still holds anything.
    if (st?.isDirectory()) await rmdir(full(cwd, d)).catch(() => undefined);
  }
}

/**
 * Paths whose state on disk differs from `seed`, which has them as `side` of the changes says.
 * Paths `seed` has are re-hashed into a throwaway index; the others must be absent.
 */
async function differsOnDisk(
  git: Git,
  cwd: string,
  tmp: string,
  seed: string,
  changes: TreeChange[],
  side: Side,
): Promise<string[]> {
  const off: string[] = [];
  const listings = new Map<string, Promise<Dirent[] | null>>();
  for (const c of changes.filter((x) => absentOn(x, side))) {
    const dir = parentOf(c.path);
    if (!listings.has(dir)) {
      listings.set(
        dir,
        readdir(full(cwd, dir), { withFileTypes: true }).catch(() => null),
      );
    }
    // The folder's own listing, so on a case-insensitive disk `README.md` doesn't find `Readme.md`.
    // A folder there is judged by the paths under it (and by checkInTheWay); anything else counts.
    const name = c.path.slice(c.path.lastIndexOf("/") + 1);
    const entries = await listings.get(dir);
    if (entries?.some((e) => e.name === name && !e.isDirectory())) off.push(c.path);
  }
  const present = changes.filter((x) => !absentOn(x, side)).map((x) => x.path);
  if (present.length === 0) return off;
  const index = path.join(tmp, "check.index");
  await rm(index, { force: true });
  // quirk: GIT-024
  // The user's `core.safecrlf` may refuse a file for a commit; here it would only stop the look.
  const quiet = configEnv([["core.safecrlf", "false"]]);
  const env = { ...quiet, GIT_INDEX_FILE: toGitEnvPath(index) };
  // quirk: GIT-001
  // Seeded from a tree object, so no stat data: `add` hashes each listed path from disk.
  await git.run(["read-tree", seed], { cwd, env });
  await git.run(["add", "-A", "--sparse", "--pathspec-from-file=-", "--pathspec-file-nul"], {
    cwd,
    env,
    input: nul(present),
  });
  const now = await git.text(["write-tree"], { cwd, env });
  if (now !== seed) off.push(...(await treeChanges(git, cwd, seed, now)).map((c) => c.path));
  return off;
}

/** `base` with every change applied, built in a throwaway index. Removals go first. */
async function withChanges(
  git: Git,
  cwd: string,
  tmp: string,
  base: string,
  changes: TreeChange[],
): Promise<string> {
  const env = { GIT_INDEX_FILE: toGitEnvPath(path.join(tmp, "target.index")) };
  await git.run(["read-tree", base], { cwd, env });
  const lines = [
    ...changes.filter((c) => absentOn(c, "new")).map((c) => `0 ${c.oldOid}\t${c.path}`),
    ...changes.filter((c) => !absentOn(c, "new")).map((c) => `${c.newMode} ${c.newOid}\t${c.path}`),
  ];
  await git.run(["update-index", "-z", "--index-info"], { cwd, env, input: nul(lines) });
  return git.text(["write-tree"], { cwd, env });
}

function checkPath(p: string): void {
  const parts = p.split("/");
  const bad =
    p.includes("\\") ||
    p.includes("\0") ||
    /^[A-Za-z]:/.test(p) ||
    parts.some((s) => s === "" || s === "." || s === ".." || s.toLowerCase() === ".git");
  if (bad) throw new GitError("invalid", `Not a path inside the checkout: ${JSON.stringify(p)}`);
}

function absentOn(c: TreeChange, side: Side): boolean {
  return NONE.test(side === "new" ? c.newMode : c.oldMode);
}

/** The folder a path sits in, or "" at the top. */
function parentOf(rel: string): string {
  const cut = rel.lastIndexOf("/");
  return cut < 0 ? "" : rel.slice(0, cut);
}

function full(cwd: string, rel: string): string {
  return rel ? path.join(cwd, ...rel.split("/")) : cwd;
}

async function lstatOrNull(file: string): Promise<Stats | null> {
  return lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  });
}

function nul(items: string[]): string {
  return `${items.join("\0")}\0`;
}

function names(paths: string[]): string {
  const shown = paths.slice(0, 5).join(", ");
  return paths.length > 5 ? `${shown} and ${paths.length - 5} more` : shown;
}
