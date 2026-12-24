// @mythra/git: repository inspection, managed worktrees, snapshots, diffs and tree identity.
// A pure library: it runs `git` with argument arrays and imports nothing from the engine.

export { betweenCommits } from "./between-commits.ts";
export { type Branches, branchTip, readBranches, shortBranch } from "./branches.ts";
export {
  callOffOperation,
  headOnceCalledOff,
  type OperationKind,
  operationKind,
  operationUnderWay,
  returnOperation,
  saveOperation,
} from "./call-off.ts";
export { type CloneProgress, cloneRepository } from "./clone.ts";
export { type CommittedChanges, commitChanges } from "./commit-changes.ts";
export {
  type CommittedFile,
  commitFile,
  readCommittedFile,
} from "./committed-file.ts";
export { clearCutWorktree } from "./cut-worktree.ts";
export {
  type DiffSummary,
  diffTrees,
  filePatch,
  filePatches,
} from "./diffs.ts";
export {
  type FolderBytes,
  folderBytes,
  freeBytes,
  snapshotBytes,
} from "./disk.ts";
export { DisposableTrees } from "./disposable.ts";
export { GitError, isGitError } from "./errors.ts";
export {
  ignoredPaths,
  listFiles,
} from "./files.ts";
export { finishKeep, type KeepFinish, type UnfinishedKeep } from "./finish-keep.ts";
export { addRemote, makeFirstCommit, pushHead } from "./first-commit.ts";
export { commitFirstFiles, type FirstFiles } from "./first-files.ts";
export { createGh, type Gh, GhError, ghStatus, type PullRequest } from "./gh.ts";
export {
  GITHUB_SITE,
  type GitHubAccess,
  type GitHubRepo,
  gitHubRepo,
  parseGitHubUrl,
} from "./github-url.ts";
export { hiddenWork } from "./hidden-work.ts";
export { fillIdentity, type GitIdentity, hasIdentity } from "./identity.ts";
export {
  applyTreeChanges,
  keepTree,
  readCommit,
  syncIndexToKept,
  treeWithEntries,
} from "./keep.ts";
export {
  commitTree,
  fastForwardCheckout,
  isAncestor,
  type LandPlan,
  moveRef,
  planLand,
  treeOf,
  undoCutMove,
} from "./land.ts";
export { type Latest, latestOf } from "./latest.ts";
export type { LeftOut } from "./left-out.ts";
export { mergedInto } from "./merged.ts";
export { changedNested, type NestedRepos, readNested } from "./nested.ts";
export { runNetwork, withGitHub, withTrust } from "./network.ts";
export { type OwnChange, type OwnChanges, ownChanges } from "./own-changes.ts";
export { applyOwnCommit, makeOwnCommit, type OwnCommit } from "./own-commit.ts";
export { splitNul } from "./parse.ts";
export {
  resolveRealPath,
  samePath,
} from "./paths.ts";
export {
  ghPullRequests,
  type MergeMethod,
  type MergeRules,
  mergeRules,
  type PullRequestDetail,
  type PullRequests,
} from "./pulls.ts";
export {
  fetchBranch,
  pushBranch,
  type RemoteDistance,
  remoteBranchTip,
  remoteDistance,
  remoteUrl,
  upstreamOf,
} from "./remote.ts";
export {
  locateHead,
  locateRepo,
  readHead,
  readStatus,
  resolveCommit,
} from "./repo.ts";
export { restoreSnapshot } from "./restore.ts";
export {
  restorePaths,
  stagedPaths,
  type TreeChange,
  treeChanges,
} from "./restore-paths.ts";
export {
  createGit,
  type Git,
  type Trust,
} from "./run.ts";
export { makeStash, type PutBack, putBack, setAside } from "./set-aside.ts";
export { pruneSnapshotRefs } from "./snapshot-gc.ts";
export {
  captureSnapshot,
  captureTrees,
  hashTree,
  treeIdentity,
} from "./snapshots.ts";
export { type LockOptions, type LockRemoval, removeStaleLock } from "./stale-lock.ts";
export { readTreeFiles } from "./tree-files.ts";
export { type UnfinishedWork, unfinishedWork } from "./under-way.ts";
export {
  createWorktree,
  listWorktrees,
  removeWorktree,
} from "./worktrees.ts";
