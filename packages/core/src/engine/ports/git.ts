// Git, behind a port: worktrees, snapshots, diffs, Keep and undo; and Land's runners.
import type {
  Branches,
  CommittedChanges,
  FirstFiles,
  FolderBytes,
  Gh,
  Git,
  DiffSummary as GitDiffSummary,
  GitIdentity,
  KeepFinish,
  Latest,
  LockRemoval,
  NestedRepos,
  TreeChange,
  UnfinishedKeep,
} from "@mythra/git";

/** Land (src/land) drives @mythra/git's land, remote and gh functions with these runners. */
export interface LandTools {
  git: Git;
  /** The GitHub CLI; tests point it at a fake. */
  gh: Gh;
}

/** A name and email to commit with. */
export type { GitIdentity };

export interface RepoProbe {
  kind: "git" | "folder";
  /** The work tree's top for a repository, else the folder itself (real path). */
  root: string;
}

export interface GitPort {
  /** The physical path, junctions and symlinks resolved: the checkout lease identity. */
  realPath(path: string): Promise<string>;
  probe(path: string): Promise<RepoProbe>;
  /** `git init` in a folder that's in no repository, on `main`. Without it, folders stay as they are. */
  init?(path: string): Promise<void>;
  /** Whether the user has a name and email to commit with, wherever Git keeps them. */
  hasIdentity?(path?: string): Promise<boolean>;
  /**
   * Writes what's missing of the user's name and email to this repository's own config, and nowhere
   * else. Only for a repository Mythra just made.
   */
  fillIdentity?(path: string, who: GitIdentity): Promise<void>;
  /**
   * An empty first commit in a repository without one, with the identity Git finds there. Throws when
   * there is none (`project.create`).
   */
  firstCommit?(path: string, message: string): Promise<void>;
  /**
   * The folder's own files as the first commit of its repository, without likely secrets, very large
   * files and repositories inside. `who` commits when Git finds no identity.
   */
  firstFiles?(path: string, o: { message: string; who: GitIdentity | null }): Promise<FirstFiles>;
  /** The local branches, the one checked out, and the repository's default. */
  branches?(path: string): Promise<Branches>;
  /** The branch that's checked out, or null when HEAD is on none. */
  currentBranch?(path: string): Promise<string | null>;
  /** A local branch's commit, or null when there's none of that name. */
  branchTip?(path: string, branch: string): Promise<string | null>;
  /** The commit new work on a branch starts from, after asking its remote for at most `timeoutMs`. */
  latest?(path: string, branch: string, o: { timeoutMs: number }): Promise<Latest>;
  /** Commits everything uncommitted on the branch that's checked out, which has to be `branch`. */
  commitChanges?(
    path: string,
    o: { branch: string; message: string; who: GitIdentity | null },
  ): Promise<CommittedChanges>;
  /** The paths with uncommitted changes, untracked ones included. */
  changedFiles?(path: string): Promise<string[]>;
  /** HEAD's commit, or null while its branch has none (a worktree can't start there). */
  headCommit?(path: string): Promise<string | null>;
  /** The Git folder a repository's worktrees share, where its branches are kept. */
  gitFolder?(path: string): Promise<string>;
  createWorktree(o: {
    repo: string;
    root: string;
    slug: string;
    base: string;
  }): Promise<{ path: string; branch: string; baseCommit: string }>;
  /**
   * Removes what making `slug`'s worktree under `root` left when the engine died in it (the
   * worktree, whole or half made, and its branch), so it can be made again. Only for one nothing has
   * worked in.
   */
  clearCutWorktree(o: { repo: string; root: string; slug: string }): Promise<void>;
  /**
   * A new managed worktree holding `from`'s current snapshot (tracked, staged and non-ignored
   * untracked files): a worktree child that starts from its parent's uncommitted edits.
   */
  forkWorktree?(o: {
    repo: string;
    root: string;
    slug: string;
    from: string;
    /** The snapshot ref's scope (default `delegation`). */
    scope?: string;
  }): Promise<{ path: string; branch: string; baseCommit: string; snapshotRef: string }>;
  /**
   * A new managed worktree at `head` holding exactly `tree` (a pinned snapshot's files, verified
   * after the restore; changes are left unstaged): a hand-off to a new worktree.
   */
  restoreWorktree?(o: {
    repo: string;
    root: string;
    slug: string;
    head: string;
    tree: string;
  }): Promise<{ path: string; branch: string; baseCommit: string }>;
  /**
   * Deletes the snapshot refs whose scope starts with `scopePrefix` (this engine's `<hostId>.`),
   * whose tree isn't in `keepTrees`, and that are older than `minAgeMs`; at most `max` of them.
   * `unowned`: scopes from before refs named an engine, whose refs go at an age of their own.
   */
  pruneSnapshots?(
    repo: string,
    o: {
      scopePrefix: string;
      keepTrees: ReadonlySet<string>;
      minAgeMs: number;
      max: number;
      unowned: { scopes: readonly string[]; minAgeMs: number };
      now: number;
    },
  ): Promise<{ deleted: number }>;
  /**
   * Hashes the working tree (tracked + non-ignored untracked) and pins it under a private ref. With
   * `nested`, also what the repositories inside it hold now, which no tree does.
   */
  snapshot(
    path: string,
    scope: string,
    o?: { nested?: boolean },
  ): Promise<{ head: string | null; tree: string; nested?: NestedRepos }>;
  /** Deletes an `index.lock` of the repository at `repo` that no running Git command can still hold. */
  removeLock?(repo: string, lock: string): Promise<LockRemoval>;
  /**
   * What `git ls-files` lists from `path` (tracked plus untracked files the ignore rules don't
   * exclude, or with `tracked` only the tracked ones), relative to it, at most `maxFiles`: the files
   * a message can mention (M3.29). A path may still lead out of the folder through a link; callers
   * check each one's real path (GIT-025).
   */
  listFiles?(
    path: string,
    o: { maxFiles: number; tracked?: boolean },
  ): Promise<{ files: string[]; truncated: boolean }>;
  /** The working tree's tree id right now, without pinning it. */
  liveTree(path: string): Promise<string>;
  /**
   * The same id and nothing else: the tree itself can't be read afterwards, and the repository
   * doesn't grow, however often it's asked (GIT-030). Default `liveTree`.
   */
  hashTree?(path: string): Promise<string>;
  /** Which of these paths, relative to `path`, Git ignores. Without it, every change counts. */
  ignoredPaths?(path: string, files: readonly string[]): Promise<ReadonlySet<string>>;
  diff(path: string, fromTree: string, toTree: string): Promise<GitDiffSummary>;
  /** One file's patch; `oldFile` is where a renamed one was, so the pair stays together. */
  filePatch(
    path: string,
    fromTree: string,
    toTree: string,
    file: string,
    contextLines: number,
    oldFile?: string,
  ): Promise<{ patch: string; truncated: boolean; binary: boolean }>;
  /** Patches without context lines, by path, of files that differ between two trees. */
  filePatches(
    path: string,
    fromTree: string,
    toTree: string,
    files: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;
  /** A commit's id, tree and parents (`rev` may be `HEAD`). */
  commitInfo(path: string, rev: string): Promise<{ id: string; tree: string; parents: string[] }>;
  /** Every path that differs between two trees; a rename is a deletion plus an addition. */
  treeChanges(path: string, fromTree: string, toTree: string): Promise<TreeChange[]>;
  /** Paths whose staged content (Git's index) differs from HEAD. */
  stagedPaths(path: string): Promise<string[]>;
  /**
   * Undo: sets `paths` in the working tree, in place, as `to` has them, provided they still hold
   * what `from` has. A GitError `dirty` (one changed) or `invalid` (something in the way) means
   * nothing was written; `restore-partial` that writing stopped and couldn't be put back. Never
   * touches HEAD, the index, other paths or ignored files. Returns `from` with those paths from
   * `to` (what the checkout now holds) and how many paths changed.
   */
  restorePaths(
    path: string,
    o: { from: string; to: string; paths: readonly string[] },
  ): Promise<{ tree: string; changed: number }>;
  /** A merge (or a rebase, cherry-pick, revert) begun there and not finished, or conflicts left; else null. */
  unfinished?(path: string): Promise<{ what: string | null; conflicts: string[] } | null>;
  /** The merge, rebase, cherry-pick or revert under way there, as text that's the same until it ends, or "". */
  operation(path: string): Promise<string>;
  /** Undo of a turn that began one: writes it down for `returnOperation`, and gives the Git object. */
  saveOperation(path: string): Promise<string>;
  /** Git forgets `operation`, and its index is HEAD's again (a rebase's: its branch's). Touches no file. */
  callOff(path: string, operation: string): Promise<void>;
  /**
   * Redo: what puts a saved one back, to call once the files are. Null when it's still under way. A
   * GitError `invalid` means it can't be, and nothing changed.
   */
  returnOperation(path: string, object: string): Promise<(() => Promise<void>) | null>;
  /** `onto` with the paths that differ between `from` and `to` set as `to` has them. */
  applyChanges(path: string, o: { onto: string; from: string; to: string }): Promise<string>;
  /**
   * Keep: commits `tree` exactly on top of `expectedHead` and moves HEAD's branch to it (compare
   * and set), then sets the index entries of the paths that commit changed as it has them, leaving
   * every other entry (what the user staged) alone. Runs no hook; never pushes.
   */
  keep(o: { path: string; tree: string; expectedHead: string; message: string }): Promise<{
    commit: string;
    /** Short branch name, or null when HEAD is detached. */
    branch: string | null;
    indexReset: boolean;
    /** The `index.lock` that kept the index from being set, when that was why. */
    lock?: string;
    /** When the index wasn't set: what it had, for `finishKeep`. */
    staged?: string;
  }>;
  /**
   * Keep's index step by itself, for a `commit` on `parent` that an earlier Keep made before the
   * engine died. Not `ok` when Git refused.
   */
  syncIndex(o: {
    path: string;
    parent: string;
    commit: string;
  }): Promise<{ ok: boolean; lock?: string; staged?: string }>;
  /** The same later, when the user asks: only where nothing has changed since (PLATFORM-074). */
  finishKeep?(path: string, o: UnfinishedKeep): Promise<KeepFinish>;
  /** How many files in a worktree have changes that aren't committed (untracked ones included). */
  uncommitted(path: string): Promise<number>;
  /** What removing a folder would free, counted in the background until it's done (M4.6). */
  folderBytes?(path: string, signal: AbortSignal): Promise<FolderBytes>;
  /** What the snapshots under `scopePrefix` take in a repository, or null when Git can't say. */
  snapshotBytes?(repo: string, scopePrefix: string, signal: AbortSignal): Promise<number | null>;
  /** Free space on the drive a folder is on, or would be; null when the system doesn't say. */
  freeBytes?(path: string): Promise<number | null>;
  /**
   * Removes a worktree Mythra created (never another). Refuses uncommitted changes unless
   * `discardUncommitted`; deletes its branch only when no commit on it is missing elsewhere.
   * Throws a GitError (`dirty`, `not-owned`, `not-found`, ...).
   */
  removeWorktree(o: {
    repo: string;
    path: string;
    discardUncommitted: boolean;
    /** Land: the branch also counts as merged when its work is on this ref by squash or rebase. */
    mergedInto?: string;
  }): Promise<{
    freedBytes: number;
    branch: { name: string; deleted: boolean; keptReason?: string };
  }>;
}
