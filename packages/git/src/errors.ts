/** Why a Git operation failed. Callers branch on `code`, never on the message. */
export type GitErrorCode =
  | "git-failed" // git exited with a code the caller didn't accept
  | "spawn-failed" // the git executable couldn't be started
  | "timeout"
  | "aborted"
  | "output-too-large"
  | "argv-too-long" // the command line wouldn't fit Windows' limit
  | "not-a-repo"
  | "invalid" // a caller-supplied value was refused before running anything
  | "network-path" // a path that would make Windows contact a remote host
  | "not-found"
  | "not-owned" // a worktree Mythra didn't create
  | "dirty" // uncommitted changes would be lost
  | "index-locked" // another Git command has the checkout's index; nothing was done
  | "unmerged" // commits only this worktree's branch holds would be lost
  | "head-moved" // a hook moved HEAD or the branch after Git succeeded
  | "restore-mismatch" // a restored tree doesn't match its snapshot by content
  | "github-sign-in" // no credentials for GitHub: signing in to it in Mythra is the way on
  | "github-denied" // GitHub doesn't let the signed-in account do it; the message says so
  | "untrusted" // it needs hooks or settings of a project the user hasn't trusted; the message says which
  | "lfs-failed" // Git LFS couldn't upload the files, so nothing was pushed
  | "restore-partial"; // an in-place restore stopped partway and couldn't put the files back

export interface GitErrorDetails {
  args?: readonly string[];
  exitCode?: number | null;
  stderr?: string;
  /** On `index-locked`: the lock's path. */
  lockFile?: string;
  cause?: unknown;
}

export class GitError extends Error {
  readonly code: GitErrorCode;
  readonly args: readonly string[];
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly lockFile: string | null;

  constructor(code: GitErrorCode, message: string, details: GitErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = "GitError";
    this.code = code;
    this.args = details.args ?? [];
    this.exitCode = details.exitCode ?? null;
    this.stderr = details.stderr ?? "";
    this.lockFile = details.lockFile ?? null;
  }
}

export function isGitError(e: unknown, code?: GitErrorCode): e is GitError {
  return e instanceof GitError && (code === undefined || e.code === code);
}
