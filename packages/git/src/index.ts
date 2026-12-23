// @mythra/git: repository inspection, managed worktrees, snapshots, diffs and tree identity.
// A pure library: it runs `git` with argument arrays and imports nothing from the engine.

export const packageName = "@mythra/git";

export { betweenCommits } from "./between-commits.ts";
export {
  type CommittedFile,
  commitFile,
  readCommittedFile,
} from "./committed-file.ts";
export { clearCutWorktree } from "./cut-worktree.ts";
export {
  type DiffLimits,
  type DiffSummary,
  diffAgainstBase,
  diffSnapshots,
  diffTrees,
  type FileChange,
  type FilePatch,
  type FileStatus,
  filePatch,
  type PatchOptions,
} from "./diffs.ts";
export {
  deleteFolder,
  type FolderBytes,
  type FolderBytesOptions,
  folderBytes,
  freeBytes,
  snapshotBytes,
} from "./disk.ts";
export { type DisposableOptions, DisposableTrees, type PinnedTree } from "./disposable.ts";
export { GitError, type GitErrorCode, isGitError } from "./errors.ts";
export {
  ignoredPaths,
  type ListedFiles,
  type ListFilesOptions,
  listFiles,
} from "./files.ts";
export { addOrigin, makeFirstCommit, pushFirstCommit } from "./first-commit.ts";
export {
  createGh,
  createPullRequest,
  findPullRequest,
  type Gh,
  GhError,
  type GhOptions,
  type GhResult,
  type GhStatus,
  ghStatus,
  type PullRequest,
  viewPullRequest,
} from "./gh.ts";
export { type HiddenWork, hiddenWork } from "./hidden-work.ts";
export { fillIdentity, type GitIdentity, hasIdentity } from "./identity.ts";
export {
  applyTreeChanges,
  type CommitInfo,
  type KeepTreeOptions,
  type KeptTree,
  keepTree,
  readCommit,
  syncIndexToKept,
  treeWithEntries,
} from "./keep.ts";
export {
  commitTree,
  fastForwardCheckout,
  isAncestor,
  type LandKind,
  type LandPlan,
  mergeTrees,
  moveRef,
  planLand,
  treeOf,
  undoCutMove,
} from "./land.ts";
export { type MergedHow, mergedInto } from "./merged.ts";
export { parseStatusZ, type StatusEntry, splitNul } from "./parse.ts";
export {
  checkoutLeaseKey,
  isNetworkPath,
  normalizePath,
  resolveRealPath,
  samePath,
  toChildPath,
} from "./paths.ts";
export {
  fetchBranch,
  type GitHubRepo,
  type PushResult,
  parseGitHubUrl,
  pushBranch,
  type RemoteBranch,
  remoteBranchTip,
  remoteUrl,
  upstreamOf,
} from "./remote.ts";
export {
  type HeadLocation,
  inspectRepo,
  locateHead,
  locateRepo,
  type ObjectFormat,
  type RepoInfo,
  type RepoLocation,
  readBranch,
  readHead,
  readStatus,
  resolveCommit,
} from "./repo.ts";
export { type RestoreOptions, restoreSnapshot } from "./restore.ts";
export {
  type RestoredPaths,
  type RestorePathsOptions,
  restorePaths,
  stagedPaths,
  type TreeChange,
  treeChanges,
} from "./restore-paths.ts";
export {
  createGit,
  type Env,
  type Git,
  type GitOptions,
  type RunOptions,
  type RunResult,
  windowsCommandLineLength,
} from "./run.ts";
export {
  type GcResult,
  gcSnapshots,
  listSnapshotRefs,
  type PruneOptions,
  pruneSnapshotRefs,
  type SnapshotBudget,
  type SnapshotRefInfo,
  selectForDeletion,
} from "./snapshot-gc.ts";
export {
  type CapturedTrees,
  type CaptureOptions,
  captureSnapshot,
  captureTrees,
  currentTreeIdentity,
  type HashOptions,
  hashTree,
  loadSnapshot,
  SNAPSHOT_REF_PREFIX,
  type Snapshot,
  snapshotRef,
  treeIdentity,
} from "./snapshots.ts";
export { readTreeFiles } from "./tree-files.ts";
export {
  BRANCH_PREFIX,
  type CreatedWorktree,
  type CreateWorktreeOptions,
  createWorktree,
  listWorktrees,
  type RemoveResult,
  type RemoveWorktreeOptions,
  removeWorktree,
  runSetup,
  type SetupHook,
  type SetupResult,
  validateSlug,
  type WorktreeEntry,
  type WorktreeMarker,
} from "./worktrees.ts";
