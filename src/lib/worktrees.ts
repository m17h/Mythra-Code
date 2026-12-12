import { invoke } from "@tauri-apps/api/core";

export type ThreadWorktreeStatus = "active" | "applied" | "merged" | "removed" | "missing";

export interface ThreadWorktreeRecord {
  threadId: string;
  projectId: string;
  projectPath: string;
  path: string;
  branch: string;
  baseCommit: string;
  gitDir: string;
  createdAt: number;
  status: ThreadWorktreeStatus;
  lastAppliedAt?: number;
  appliedTree?: string;
  mergedAt?: number;
  mergedHeadOid?: string;
  removedAt?: number;
  recreatedFromMissing?: boolean;
  /** Branch kept when folder removal completed but safe branch deletion was refused. */
  retainedBranch?: string;
  retainedBranchOid?: string;
  branchDeleteError?: string;
}

export interface WorkspaceGitInfo {
  isRepo: boolean;
  isRoot: boolean;
  hasCommit: boolean;
  branch?: string | null;
  head?: string | null;
  error?: string | null;
}

export interface WorkspaceGitInitializeResult {
  info: WorkspaceGitInfo;
  initialized: boolean;
  createdCommit: boolean;
  trackedFiles: number;
}

export interface CreatedWorktree {
  path: string;
  branch: string;
  baseCommit: string;
  gitDir: string;
}

export interface WorktreeStatus {
  headOid?: string | null;
  sourceBranch?: string | null;
  exists: boolean;
  registered: boolean;
  branch?: string | null;
  baseCommit?: string | null;
  changedFiles: number;
  untrackedFiles: number;
  /**
   * How many ignored files the worktree holds. The native side deliberately
   * reports a count rather than the pathnames: only the count is displayed,
   * and a generated-output directory can contain tens of thousands of entries.
   */
  ignoredFileCount: number;
  ahead: number;
  behind: number;
  clean: boolean;
}

export interface WorktreeApplyResult {
  changedFiles: number;
  additions: number;
  deletions: number;
  isolatedTree: string;
}

export interface WorktreeMergeResult {
  isolatedHeadOid: string;
  sourceCommit: string;
  isolatedTree: string;
}

export interface WorktreeRemoveResult {
  folderRemoved: boolean;
  branchDeleted: boolean;
  retainedBranch: string | null;
  retainedBranchOid: string | null;
  branchDeleteError: string | null;
}

export function executionPathForThread(
  threadId: string | null | undefined,
  logicalPath: string,
  records: Record<string, ThreadWorktreeRecord>,
): string {
  if (!threadId) return logicalPath;
  const record = records[threadId];
  return record ? record.path : logicalPath;
}

export async function readWorkspaceGitInfo(cwd: string): Promise<WorkspaceGitInfo> {
  return invoke<WorkspaceGitInfo>("workspace_git_info", { cwd });
}

export async function initializeWorkspaceGit(cwd: string): Promise<WorkspaceGitInitializeResult> {
  return invoke<WorkspaceGitInitializeResult>("workspace_git_initialize", { cwd });
}

/** Opt-in repository creation only: no staging, commits, or existing-repository changes. */
export async function automaticallyInitializeWorkspaceGit(cwd: string): Promise<{ initialized: boolean }> {
  return invoke<{ initialized: boolean }>("workspace_git_auto_initialize", { cwd, enabled: true });
}

export async function createThreadWorktree(
  projectPath: string,
  label: string,
  handoff?: import("../types").ThreadHandoff["worktree"],
): Promise<CreatedWorktree> {
  return invoke<CreatedWorktree>("worktree_create", { projectPath, label, handoff });
}

export async function recreateThreadWorktree(
  projectPath: string,
  branch: string,
  label: string,
): Promise<CreatedWorktree> {
  return invoke<CreatedWorktree>("worktree_recreate", { projectPath, branch, label });
}

export async function readWorktreeStatus(
  projectPath: string,
  worktreePath: string,
  branch: string,
  baseCommit: string,
): Promise<WorktreeStatus> {
  return invoke<WorktreeStatus>("worktree_status", {
    projectPath,
    worktreePath,
    branch,
    baseCommit,
  });
}

export async function applyWorktreeToSource(
  threadId: string,
  projectPath: string,
  worktreePath: string,
  baseCommit: string,
  safetyId: string,
): Promise<WorktreeApplyResult> {
  return invoke<WorktreeApplyResult>("worktree_apply_to_source", {
    threadId,
    projectPath,
    worktreePath,
    baseCommit,
    safetyId,
  });
}

export async function mergeWorktreeBranch(
  threadId: string,
  projectPath: string,
  worktreePath: string,
  branch: string,
  safetyId: string,
  expectedSourceBranch: string,
  expectedSourceHeadOid: string,
): Promise<WorktreeMergeResult> {
  return invoke<WorktreeMergeResult>("worktree_merge_branch", {
    threadId,
    projectPath,
    worktreePath,
    branch,
    safetyId,
    expectedSourceBranch,
    expectedSourceHeadOid,
  });
}

export async function removeThreadWorktree(
  threadId: string | undefined,
  projectPath: string,
  worktreePath: string,
  branch: string,
  force: boolean,
  deleteBranch: boolean,
  expectedRetainedBranchOid?: string,
): Promise<WorktreeRemoveResult> {
  return invoke<WorktreeRemoveResult>("worktree_remove", {
    threadId,
    projectPath,
    worktreePath,
    branch,
    force,
    deleteBranch,
    expectedRetainedBranchOid,
  });
}

export async function setWorktreeAppliedBaseline(
  threadId: string,
  projectPath: string,
  baseline: string,
): Promise<string> {
  return invoke<string>("worktree_set_applied_baseline", {
    threadId,
    projectPath,
    baseline,
  });
}
