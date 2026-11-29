import { useEffect, useRef } from "react";
import { setAppToolsHost, type AppToolsHost, type AppToolsThreadContext } from "../lib/appTools/host";
import type { ProjectCheckResult } from "../lib/projectChecks";
import { hostCommandBusy } from "../lib/remote/host/commandActions";
import type { ProjectTerminalSnapshot } from "../lib/terminalSnapshot";
import type { ThreadPullRequestAccess } from "../lib/threadPullRequests";
import type { ThreadWorktreeRecord } from "../lib/worktrees";
import type { PermissionMode, Project, ProjectRunCommand } from "../types";
import type { ProjectCheckScope } from "./useProjectChecks";

/**
 * What App.tsx hands the project control tools: the same functions the
 * top-bar Run button and Changes > Run checks already use. Read through a
 * ref on every call, so a tool always sees the current render's state.
 */
export interface AppToolsHostSources {
  projectForThread: (rootThreadId: string) => Project | undefined;
  executionPathFor: (rootThreadId: string, logicalPath: string) => string;
  worktreeFor: (rootThreadId: string) => ThreadWorktreeRecord | undefined;
  worktreesBusy: () => boolean;
  runProject: AppToolsHost["runProject"];
  terminal: {
    snapshot: (scope: string, maxCharacters?: number) => ProjectTerminalSnapshot;
    runningIn: (scope: string) => { running: boolean; command: string };
    stopIn: (scope: string) => Promise<void>;
  };
  checks: {
    runningIn: (cwd: string) => boolean;
    startFor: (scope: ProjectCheckScope) => Promise<ProjectCheckResult | null>;
    latestFor: (scope: ProjectCheckScope) => ProjectCheckResult | null;
  };
  /** Runtime, pull-request and archive gates the Checks button also uses. */
  canRunChecks: (rootThreadId: string, cwd: string) => boolean;
  /** The thread pull request panel's thread-addressed paths. */
  pullRequests: () => ThreadPullRequestAccess;
  /**
   * The panel's Git-write gates for this thread's folder, except that the
   * calling thread's own running turn does not count as another agent.
   */
  pullRequestBlocked: (rootThreadId: string, cwd: string) => string | null;
}

function threadContext(sources: AppToolsHostSources, rootThreadId: string): AppToolsThreadContext | null {
  const project = sources.projectForThread(rootThreadId);
  if (!project) return null;
  const worktree = sources.worktreeFor(rootThreadId);
  const executionPath = sources.executionPathFor(rootThreadId, project.path);
  const unavailable = worktree && (worktree.status === "missing" || worktree.status === "removed")
    ? "This thread's isolated worktree is missing or removed. Recreate it from the Changes panel; nothing runs in the source folder instead."
    : worktree && sources.worktreesBusy()
      ? "Worktrees are being updated. Try again in a moment."
      : undefined;
  return {
    projectId: project.id,
    projectPath: project.path,
    ...(project.overrides?.run ? { run: project.overrides.run } : {}),
    ...(project.overrides?.check ? { check: project.overrides.check } : {}),
    executionPath,
    ...(worktree ? { worktree } : {}),
    ...(unavailable ? { unavailable } : {}),
  };
}

function checkScope(sources: AppToolsHostSources, rootThreadId: string, permission: PermissionMode): ProjectCheckScope | null {
  const context = threadContext(sources, rootThreadId);
  if (!context?.check) return null;
  const gitDir = context.worktree?.gitDir;
  return {
    projectId: context.projectId,
    threadId: rootThreadId,
    cwd: context.executionPath,
    command: context.check.command,
    checkUpdatedAt: context.check.updatedAt,
    permission,
    additionalWritableRoots: gitDir ? [gitDir] : [],
    canStart: () => sources.canRunChecks(rootThreadId, context.executionPath) && !hostCommandBusy(context.executionPath, "checks"),
  };
}

export function useAppToolsHost(sources: AppToolsHostSources): void {
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  useEffect(() => setAppToolsHost({
    threadContext: (rootThreadId) => threadContext(sourcesRef.current, rootThreadId),
    runProject: (rootThreadId: string, run: ProjectRunCommand, permission, validateDispatch) => sourcesRef.current.runProject(rootThreadId, run, permission, validateDispatch),
    terminalSnapshot: (scope, maxCharacters) => sourcesRef.current.terminal.snapshot(scope, maxCharacters),
    terminalRunning: (scope) => sourcesRef.current.terminal.runningIn(scope),
    stopTerminal: (scope) => sourcesRef.current.terminal.stopIn(scope),
    startChecks: (rootThreadId, permission, command, validateLaunch) => {
      const current = sourcesRef.current;
      const scope = checkScope(current, rootThreadId, permission);
      // Only the approved command; a different saved one never starts here.
      if (!scope || scope.command !== command || current.checks.runningIn(scope.cwd) || scope.canStart?.() === false) return null;
      return current.checks.startFor({ ...scope, validateLaunch });
    },
    checksRunning: (scope) => sourcesRef.current.checks.runningIn(scope),
    // Permission is not part of a result's identity, so any mode finds it.
    latestCheck: (rootThreadId) => {
      const scope = checkScope(sourcesRef.current, rootThreadId, "ask");
      return scope ? sourcesRef.current.checks.latestFor(scope) : null;
    },
    pullRequests: (rootThreadId) => {
      const current = sourcesRef.current;
      const context = threadContext(current, rootThreadId);
      if (!context) return null;
      return {
        access: current.pullRequests(),
        scope: {
          threadId: rootThreadId,
          cwd: context.executionPath,
          projectPath: context.projectPath,
          checkMutationAllowed: (cwd) => sourcesRef.current.pullRequestBlocked(rootThreadId, cwd),
        },
      };
    },
  }), []);
}
