import { GitError } from "./errors.ts";
import {
  type KnownHead,
  knownBranchTip,
  knownHead,
  knownLocation,
  rememberLocation,
  rememberTree,
} from "./known-repo.ts";
import { parseStatusZ, type StatusEntry } from "./parse.ts";
import { normalizePath, resolveRealPath } from "./paths.ts";
import { failed, type Git } from "./run.ts";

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

export interface HeadLocation extends RepoLocation {
  /** HEAD's commit, or null on an unborn branch. */
  head: string | null;
  /** That commit's tree. */
  headTree: string | null;
  /** Full ref HEAD points at (`refs/heads/main`), or null when detached. */
  branch: string | null;
}

export interface RepoInfo extends Omit<HeadLocation, "headTree"> {
  dirty: boolean;
  /** Tracked changes and non-ignored untracked files, exactly as `git status` counts them. */
  changes: StatusEntry[];
  /** The checkout's physical path, junctions and symlinks resolved: the writer-lease identity. */
  realPath: string;
}

// quirk: GIT-019
// `--absolute-git-dir` handles linked worktrees; a malformed `.git` is reported, never repaired.
const LOCATE = [
  "rev-parse",
  "--path-format=absolute",
  "--show-toplevel",
  "--absolute-git-dir",
  "--git-common-dir",
  "--git-path",
  "index",
  "--show-object-format",
];
const LOCATED_LINES = 5;

/** Find the repository around `at`. Throws `not-a-repo` for a folder outside any work tree. */
export async function locateRepo(git: Git, at: string): Promise<RepoLocation> {
  const known = await knownLocation(normalizePath(at));
  return known ?? (await askWhere(git, at)).loc;
}

/**
 * `locateRepo` and HEAD, without a command while HEAD is at a commit seen before: every turn waits
 * for two snapshots, which start here.
 */
export async function locateHead(git: Git, at: string): Promise<HeadLocation> {
  const known = await knownLocation(normalizePath(at));
  const seen = known && (await knownHead(known));
  if (seen) return { ...known, ...seen };
  const { loc, head } = await askWhere(git, at);
  // Without a commit to name: none yet, or something only Git can say.
  const now = head ?? (await knownHead(loc));
  if (now) return { ...loc, ...now };
  const cwd = loc.root;
  return {
    ...loc,
    head: await askHead(git, cwd),
    headTree: null,
    branch: await askBranch(git, cwd),
  };
}

/** Asks Git for both in one command, and remembers them. It fails at HEAD where there's no commit. */
async function askWhere(
  git: Git,
  at: string,
): Promise<{ loc: RepoLocation; head: KnownHead | null }> {
  const cwd = normalizePath(at);
  const args = [...LOCATE, "HEAD^{commit}", "HEAD^{tree}", "--symbolic-full-name", "HEAD"];
  const r = await git.run(args, { cwd, okCodes: [0, 128] });
  const out = r.stdout.toString("utf8").trim().split("\n");
  // What Git printed before it got to HEAD is the location.
  if (r.code !== 0 && out.length < LOCATED_LINES) throw failed(args, r.code, r.stderr);
  const loc = toLocation(out, at);
  await rememberLocation(cwd, loc);
  if (r.code !== 0) return { loc, head: null };
  const [head = "", headTree = "", ref = ""] = out.slice(LOCATED_LINES);
  rememberTree(loc, head, headTree);
  return { loc, head: { head, headTree, branch: ref === "HEAD" ? null : ref } };
}

function toLocation(out: readonly string[], at: string): RepoLocation {
  const [root, gitDir, commonDir, indexFile, format] = out;
  if (!root || !gitDir || !commonDir || !indexFile || !format) {
    throw new GitError("not-a-repo", `Not inside a Git work tree: ${at}`);
  }
  return {
    root: normalizePath(root),
    gitDir: normalizePath(gitDir),
    commonDir: normalizePath(commonDir),
    indexFile: normalizePath(indexFile),
    objectFormat: format === "sha256" ? "sha256" : "sha1",
  };
}

async function askHead(git: Git, cwd: string): Promise<string | null> {
  const r = await git.run(["rev-parse", "-q", "--verify", "HEAD^{commit}"], {
    cwd,
    okCodes: [0, 1],
  });
  return r.code === 0 ? r.stdout.toString("utf8").trim() : null;
}

async function askBranch(git: Git, cwd: string): Promise<string | null> {
  const r = await git.run(["symbolic-ref", "-q", "HEAD"], { cwd, okCodes: [0, 1] });
  return r.code === 0 ? r.stdout.toString("utf8").trim() : null;
}

/** HEAD's commit, or null on an unborn branch. */
export async function readHead(git: Git, cwd: string): Promise<string | null> {
  return (await locateHead(git, cwd)).head;
}

/** The full ref HEAD points at, or null when detached. */
export async function readBranch(git: Git, cwd: string): Promise<string | null> {
  return (await locateHead(git, cwd)).branch;
}

/**
 * Tracked changes and non-ignored untracked files, or only those among `paths` (relative to `cwd`).
 * Never writes the index (GIT-002 flags).
 */
export async function readStatus(
  git: Git,
  cwd: string,
  paths: readonly string[] = [],
): Promise<StatusEntry[]> {
  const only = paths.length > 0 ? ["--", ...paths] : [];
  const r = await git.run(
    ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", ...only],
    { cwd },
  );
  return parseStatusZ(r.stdout);
}

/** Resolve a commit-ish to a commit id. Refuses option-like input before running anything. */
export async function resolveCommit(git: Git, cwd: string, rev: string): Promise<string> {
  if (rev === "" || rev.startsWith("-")) throw new GitError("invalid", `Not a revision: ${rev}`);
  if (rev === "HEAD") {
    const head = await readHead(git, cwd);
    if (head === null) throw new GitError("not-found", `No such commit: ${rev}`);
    return head;
  }
  const loc = await knownLocation(normalizePath(cwd));
  const tip = loc && (await knownBranchTip(loc, rev));
  if (tip) return tip;
  const r = await git.run(["rev-parse", "-q", "--verify", `${rev}^{commit}`], {
    cwd,
    okCodes: [0, 1],
  });
  if (r.code !== 0) throw new GitError("not-found", `No such commit: ${rev}`);
  return r.stdout.toString("utf8").trim();
}

export async function inspectRepo(git: Git, at: string): Promise<RepoInfo> {
  const { headTree: _, ...loc } = await locateHead(git, at);
  const [changes, realPath] = await Promise.all([
    readStatus(git, loc.root),
    resolveRealPath(loc.root),
  ]);
  return { ...loc, dirty: changes.length > 0, changes, realPath };
}
