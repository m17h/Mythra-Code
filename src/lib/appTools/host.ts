// The app-side seam the project control tool handlers use. App.tsx registers
// one host (useAppToolsHost) built from the same functions the top-bar Run
// button and Changes > Run checks use, so the tools never get a second
// process launcher or a second checks runner.

import type { ProjectCheckCommand, ProjectRunCommand, PermissionMode } from "../../types";
import type { ProjectCheckResult } from "../projectChecks";
import type { ProjectTerminalSnapshot } from "../terminalSnapshot";
import type { ThreadPullRequestAccess, ThreadPullRequestScope } from "../threadPullRequests";
import type { ThreadWorktreeRecord } from "../worktrees";

export interface AppToolsProjectRunOutcome {
  started: boolean;
  reason?: string;
  exited?: boolean;
  output?: string;
}

/** One root thread's project, read fresh on every call. */
export interface AppToolsThreadContext {
  projectId: string;
  projectPath: string;
  run?: ProjectRunCommand;
  check?: ProjectCheckCommand;
  /** The thread's current execution folder (its worktree when isolated). */
  executionPath: string;
  worktree?: ThreadWorktreeRecord;
  /** Set when the execution folder cannot be used now. Never falls back. */
  unavailable?: string;
}

export interface AppToolsHost {
  threadContext(rootThreadId: string): AppToolsThreadContext | null;
  /** The Run button's own launch path (setup, then command, in the Terminal). */
  runProject(rootThreadId: string, run: ProjectRunCommand, permission: PermissionMode, validateDispatch: () => Promise<void>): Promise<AppToolsProjectRunOutcome>;
  terminalSnapshot(scope: string, maxCharacters: number): ProjectTerminalSnapshot;
  terminalRunning(scope: string): { running: boolean; command: string };
  previewSource(scope: string): { processId: string; url: string; command: string } | null;
  stopTerminal(scope: string): Promise<void>;
  /**
   * Run the saved check through the Changes panel's runner for this thread's
   * folder. Resolves when the check finishes, or null when it did not start
   * (including when the saved command is no longer `command`).
   * `validateLaunch` runs after the Git preflight, right before launch.
   */
  startChecks(rootThreadId: string, permission: PermissionMode, command: string, validateLaunch: () => Promise<void>): Promise<ProjectCheckResult | null> | null;
  checksRunning(scope: string): boolean;
  latestCheck(rootThreadId: string): ProjectCheckResult | null;
  /**
   * The thread pull request panel's paths for this root thread, in its
   * current execution folder. Null outside a saved project.
   */
  pullRequests(rootThreadId: string): { access: ThreadPullRequestAccess; scope: ThreadPullRequestScope } | null;
}

let current: AppToolsHost | null = null;

export function setAppToolsHost(host: AppToolsHost): () => void {
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function appToolsHost(): AppToolsHost {
  if (!current) throw new Error("Mythra Code's project controls are not ready yet. Try again in a moment.");
  return current;
}
