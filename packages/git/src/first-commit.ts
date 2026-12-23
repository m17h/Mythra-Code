// A new project's first commit, and its push to the GitHub repository just made for it
// (decisions/0017). `git init` makes no commit, and a worktree needs one to start from.
import { GitError, isGitError } from "./errors.ts";
import { configEnv } from "./git-config-env.ts";
import { type GitIdentity, identityVars } from "./identity.ts";
import { readBranch } from "./repo.ts";
import type { Env, Git } from "./run.ts";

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

/** Makes `url` the repository's `origin`. */
export async function addOrigin(git: Git, cwd: string, url: string): Promise<void> {
  await git.run(["remote", "add", "origin", url], { cwd });
}

const PUSH_TIMEOUT_MS = 60_000;

// quirk: GIT-035
/**
 * Pushes HEAD's branch to `origin` and makes it the upstream, signed in with `token` for this one
 * command and only for `site` (`https://github.com`). Called once and never retried: `unknown` when
 * it was cut off at the limit.
 */
export async function pushFirstCommit(
  git: Git,
  cwd: string,
  o: { site: string; token: string; timeoutMs?: number },
): Promise<"pushed" | "failed" | "unknown"> {
  try {
    const branch = await readBranch(git, cwd);
    if (!branch) throw new GitError("invalid", "HEAD isn't on a branch");
    await git.run(["push", "--porcelain", "--no-verify", "-u", "origin", `${branch}:${branch}`], {
      cwd,
      env: { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never", ...signedIn(o.site, o.token) },
      timeoutMs: o.timeoutMs ?? PUSH_TIMEOUT_MS,
    });
    return "pushed";
  } catch (err) {
    if (!isGitError(err)) throw err;
    return err.code === "timeout" ? "unknown" : "failed";
  }
}

const TOKEN = "MYTHRA_GITHUB_TOKEN";

// quirk: GIT-036
/**
 * A credential helper for one command. Its text only names the variable the token is in, so the
 * token is on no command line and in no file. It answers `get`, and ignores `store` and `erase`.
 */
function signedIn(site: string, token: string): Env {
  const key = `credential.${site}.helper`;
  const answer = `printf 'username=x-access-token\\npassword=%s\\n' "$${TOKEN}"`;
  return {
    [TOKEN]: token,
    // The empty one first drops the user's own helpers, so none is asked and none keeps the token.
    ...configEnv([
      [key, ""],
      [key, `!f() { if test "$1" = get; then ${answer}; fi; }; f`],
    ]),
  };
}
