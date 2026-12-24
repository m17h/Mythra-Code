// A new project's first commit, and the first push to a GitHub repository just made for a project
// (decisions/0017). `git init` makes no commit, and a worktree needs one to start from.
import { GitError, isGitError } from "./errors.ts";
import { configEnv } from "./git-config-env.ts";
import { type GitIdentity, identityVars } from "./identity.ts";
import { pushLfs } from "./lfs.ts";
import { runNetwork } from "./network.ts";
import { readBranch, resolveCommit } from "./repo.ts";
import type { Git } from "./run.ts";

// quirk: GIT-019
/**
 * Commits `tree` (an empty one by default) as the first commit of a repository that has none, with
 * the identity Git finds, or `who` for this one commit: it refuses when no name and email are set (it
 * mustn't guess them from the computer's name), and nothing is made up here. Plumbing, so no hook
 * runs. Never moves a branch that has a commit.
 */
export async function makeFirstCommit(
  git: Git,
  cwd: string,
  message: string,
  o: { tree?: string; who?: GitIdentity | null } = {},
): Promise<string> {
  const tree = o.tree ?? (await git.text(["mktree"], { cwd, input: "" }));
  const commit = await git.text(["commit-tree", tree, "-F", "-"], {
    cwd,
    input: `${message}\n`,
    env: { ...configEnv([["user.useConfigOnly", "true"]]), ...identityVars(o.who ?? null) },
  });
  // The empty old value means HEAD's branch mustn't exist yet.
  await git.run(["update-ref", "-m", "commit (initial): mythra", "HEAD", commit, ""], { cwd });
  return commit;
}

/** Adds the remote `name` at `url`. */
export async function addRemote(git: Git, cwd: string, name: string, url: string): Promise<void> {
  await git.run(["remote", "add", name, url], { cwd });
}

/** A whole project's history may go up, not only a new one's first commit. */
const PUSH_TIMEOUT_MS = 10 * 60_000;

// quirk: GIT-035
/**
 * Pushes HEAD's branch to a repository just made for it as `remote`, and makes it the upstream. Called
 * once and never retried: `unknown` when it was cut off at the limit.
 */
export async function pushHead(
  git: Git,
  cwd: string,
  o: { remote: string; timeoutMs?: number },
): Promise<{ state: "pushed" } | { state: "unknown" } | { state: "failed"; why: string }> {
  try {
    const branch = (await readBranch(git, cwd))?.replace(/^refs\/heads\//, "");
    if (!branch) throw new GitError("invalid", "The folder isn't on a branch.");
    const { remote } = o;
    const commit = await resolveCommit(git, cwd, `refs/heads/${branch}`);
    await pushLfs(git, cwd, { remote, branch, commit, expected: null });
    const args = ["push", "--porcelain", "--no-verify", remote, `${commit}:refs/heads/${branch}`];
    const timeoutMs = o.timeoutMs ?? PUSH_TIMEOUT_MS;
    await runNetwork(git, args, { cwd, remote, push: true, timeoutMs });
    // What `-u` does; the push may have run in a private repository, whose config is gone by now. It's
    // pushed either way, so a failure here isn't one of the push.
    const upstream = [
      ["remote", remote],
      ["merge", `refs/heads/${branch}`],
    ];
    for (const [key, value = ""] of upstream) {
      await git.run(["config", `branch.${branch}.${key}`, value], { cwd }).catch(() => {});
    }
    return { state: "pushed" };
  } catch (err) {
    if (!isGitError(err)) throw err;
    if (err.code === "timeout") return { state: "unknown" };
    return { state: "failed", why: err.message.replace(/^git \S+: /, "Git said: ") };
  }
}
