// The commit a new worktree starts from when it starts from a branch: the newest the branch has, here
// or on its remote. The remote gets a few seconds; without an answer the work starts from what's here,
// and the thread says so in one line.
// quirk: GIT-045
import type { Latest } from "@mythra/git";
import type { GitPort } from "./ports.ts";

/** How long a new thread waits for the remote. */
export const FETCH_DEADLINE_MS = 5_000;

export interface StartPoint {
  commit: string;
  /** What to tell the user about it, or null when there's nothing to tell. */
  note: string | null;
}

/** The project folder's branch, or null when it's on none (or can't be read). */
export async function currentBranch(git: GitPort, path: string): Promise<string | null> {
  return (await git.currentBranch?.(path).catch(() => null)) ?? null;
}

const UNREACHED = {
  timeout: (remote: string) => `${remote} didn't answer in time`,
  refused: (remote: string) => `${remote} refused the connection or needs a sign-in`,
  untrusted: (remote: string) =>
    `${remote} needs Git settings of this project, which you haven't trusted yet`,
  failed: (remote: string) => `${remote} couldn't be reached`,
};

export function startNote(branch: string, l: Latest): string | null {
  if (l.from === "local") return null;
  const theirs = `${l.upstream.remote}/${l.upstream.branch}`;
  if (l.from === "remote") {
    const n = l.ahead === 1 ? "1 commit" : `${l.ahead} commits`;
    return `Started from ${theirs}, which has ${n} your ${branch} doesn't have yet.`;
  }
  const here = `Started from your ${branch} as it is on this computer:`;
  if (l.from === "diverged") return `${here} it and ${theirs} each have commits the other doesn't.`;
  return `${here} ${UNREACHED[l.why](l.upstream.remote)}, so newer commits there may be missing.`;
}

/** Throws when the branch is gone. */
export async function startPoint(git: GitPort, repo: string, branch: string): Promise<StartPoint> {
  if (!git.latest) {
    return { commit: (await git.commitInfo(repo, `refs/heads/${branch}`)).id, note: null };
  }
  const l = await git.latest(repo, branch, { timeoutMs: FETCH_DEADLINE_MS });
  return { commit: l.commit, note: startNote(branch, l) };
}
