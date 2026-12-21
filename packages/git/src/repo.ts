import { GitError } from "./errors.ts";
import { parseStatusZ, type StatusEntry } from "./parse.ts";
import { normalizePath, resolveRealPath } from "./paths.ts";
import type { Git } from "./run.ts";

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

export interface RepoInfo extends RepoLocation {
  /** HEAD's commit, or null on an unborn branch. */
  head: string | null;
  /** Full ref HEAD points at (`refs/heads/main`), or null when detached. */
  branch: string | null;
  dirty: boolean;
  /** Tracked changes and non-ignored untracked files, exactly as `git status` counts them. */
  changes: StatusEntry[];
  /** The checkout's physical path, junctions and symlinks resolved: the writer-lease identity. */
  realPath: string;
}

/** Find the repository around `at`. Throws `not-a-repo` for a folder outside any work tree. */
export async function locateRepo(git: Git, at: string): Promise<RepoLocation> {
  const cwd = normalizePath(at);
  // quirk: GIT-019
  // `--absolute-git-dir` handles linked worktrees; a malformed `.git` is reported, never repaired.
  const out = await git.text(
    [
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
      "--absolute-git-dir",
      "--git-common-dir",
      "--git-path",
      "index",
      "--show-object-format",
    ],
    { cwd },
  );
  const [root, gitDir, commonDir, indexFile, format] = out.split("\n");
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

/** HEAD's commit, or null on an unborn branch. */
export async function readHead(git: Git, cwd: string): Promise<string | null> {
  const r = await git.run(["rev-parse", "-q", "--verify", "HEAD^{commit}"], {
    cwd,
    okCodes: [0, 1],
  });
  return r.code === 0 ? r.stdout.toString("utf8").trim() : null;
}

/** The full ref HEAD points at, or null when detached. */
export async function readBranch(git: Git, cwd: string): Promise<string | null> {
  const r = await git.run(["symbolic-ref", "-q", "HEAD"], { cwd, okCodes: [0, 1] });
  return r.code === 0 ? r.stdout.toString("utf8").trim() : null;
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
  const r = await git.run(["rev-parse", "-q", "--verify", `${rev}^{commit}`], {
    cwd,
    okCodes: [0, 1],
  });
  if (r.code !== 0) throw new GitError("not-found", `No such commit: ${rev}`);
  return r.stdout.toString("utf8").trim();
}

export async function inspectRepo(git: Git, at: string): Promise<RepoInfo> {
  const loc = await locateRepo(git, at);
  const [head, branch, changes, realPath] = await Promise.all([
    readHead(git, loc.root),
    readBranch(git, loc.root),
    readStatus(git, loc.root),
    resolveRealPath(loc.root),
  ]);
  return { ...loc, head, branch, dirty: changes.length > 0, changes, realPath };
}
