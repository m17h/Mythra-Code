// `git.push` (protocol.md §6 "Remotes"): "Push to GitHub". Only ever what the user saw and asked for: the
// branch in the project folder at the commit it had, onto the remote branch where it was. The remote is
// asked once; a resend after a lost answer finds the commit there already.
import { isGitError, pushBranch, remoteBranchTip, resolveCommit, upstreamOf } from "@mythra/git";
import type { ProjectId } from "@mythra/protocol";
import { EngineError } from "../engine/errors.ts";
import { type Handled, type HandlerCtx, onGlobal } from "../engine/handlers/context.ts";
import { gitProject, remoteProblem } from "./status.ts";

interface PushArgs {
  projectId: ProjectId;
  branch: string;
  commit: string;
  tip: string | null;
}

interface Pushed {
  state: "pushed" | "rejected" | "unknown" | "failed";
  problem: string | null;
  signIn: boolean;
  trust?: true;
}

export async function pushBranchNow(ctx: HandlerCtx, a: PushArgs): Promise<Handled> {
  const { git } = ctx.core.ports.land;
  const { path } = await gitProject(ctx.core, a.projectId);
  const { branch, commit } = a;
  const now = await resolveCommit(git, path, `refs/heads/${branch}`).catch(() => null);
  if (now !== commit) {
    throw new EngineError("STALE_SOURCE", `${branch} changed since this was shown; look again.`);
  }
  const up = await upstreamOf(git, path, branch);
  if (!up)
    throw new EngineError("INVALID_STATE", "This project has no remote to push to.", {
      details: { state: "noRemote" },
    });
  const name = `${up.remote}/${up.branch}`;
  const result = await pushBranch(git, path, { ...up, commit, expected: a.tip })
    .then(async (state): Promise<Pushed> => {
      if (state === "pushed") return { state, problem: null, signIn: false };
      if (state === "unknown") {
        const problem = `The push didn't finish in time and ${up.remote} couldn't confirm it. Look again before you push again.`;
        return { state, problem, signIn: false };
      }
      const there = await remoteBranchTip(git, path, up).catch(() => null);
      if (there === commit) return { state: "pushed", problem: null, signIn: false };
      const problem = `${name} changed since this was shown, so nothing was pushed. Look again.`;
      return { state, problem, signIn: false };
    })
    .catch((err: unknown): Pushed => {
      const problem = remoteProblem(err, up.remote);
      const signIn = isGitError(err, "github-sign-in");
      const trust = isGitError(err, "untrusted") ? { trust: true as const } : {};
      return { state: "failed", problem, signIn, ...trust };
    });
  return onGlobal(ctx, (tx) => {
    tx.result = result;
  });
}
