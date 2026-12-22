// A new project's first commit, and its push to the GitHub repository just made for it
// (decisions/0017). `git init` makes no commit, and a worktree needs one to start from.
import { GitError, isGitError } from "./errors.ts";
import { readBranch } from "./repo.ts";
import type { Env, Git } from "./run.ts";

// quirk: GIT-019
/**
 * Commits an empty tree as the first commit of a repository that has none, as the user: Git refuses
 * when no name and email are set (it mustn't guess them from the computer's name), and nothing is
 * made up or written to config. Plumbing, so no hook runs. Never moves a branch that has a commit.
 */
export async function makeFirstCommit(git: Git, cwd: string, message: string): Promise<string> {
  const tree = await git.text(["mktree"], { cwd, input: "" });
  const commit = await git.text(["commit-tree", tree, "-F", "-"], {
    cwd,
    input: `${message}\n`,
    env: configEnv([["user.useConfigOnly", "true"]]),
  });
  // The empty old value means HEAD's branch mustn't exist yet.
  await git.run(["update-ref", "-m", "commit (initial): mythra", "HEAD", commit, ""], { cwd });
  return commit;
}

const PUSH_TIMEOUT_MS = 60_000;

// quirk: GIT-035
/**
 * Pushes HEAD's branch to `origin` and makes it the upstream. Signs in with `gh`'s own helper for
 * the repository's site, for this command only, since `gh` made the repository and Git may have no
 * sign-in of its own. Called once and never retried: `unknown` when it was cut off at the limit.
 */
export async function pushFirstCommit(
  git: Git,
  cwd: string,
  o: { url: string | null; timeoutMs?: number },
): Promise<"pushed" | "failed" | "unknown"> {
  try {
    const branch = await readBranch(git, cwd);
    if (!branch) throw new GitError("invalid", "HEAD isn't on a branch");
    await git.run(["push", "--porcelain", "--no-verify", "-u", "origin", `${branch}:${branch}`], {
      cwd,
      env: { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never", ...ghSignIn(o.url) },
      timeoutMs: o.timeoutMs ?? PUSH_TIMEOUT_MS,
    });
    return "pushed";
  } catch (err) {
    if (!isGitError(err)) throw err;
    return err.code === "timeout" ? "unknown" : "failed";
  }
}

/** What `gh auth setup-git` would write to the user's config, for one command. */
function ghSignIn(url: string | null): Env {
  if (!url || !URL.canParse(url)) return {};
  const key = `credential.${new URL(url).origin}.helper`;
  // The empty one first drops the helpers configured so far.
  return configEnv([
    [key, ""],
    [key, "!gh auth git-credential"],
  ]);
}

/** Config for one command, through the environment: `args[0]` stays the command's name. */
function configEnv(entries: readonly (readonly [string, string])[]): Env {
  const env: Env = { GIT_CONFIG_COUNT: String(entries.length) };
  for (const [i, [key, value]] of entries.entries()) {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  }
  return env;
}
