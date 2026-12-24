// Git LFS on a push. Its files aren't in the commits, which hold pointers to them; the `pre-push` hook
// that Git LFS installs uploads them. Mythra runs no hooks when it pushes, so it does what that one does
// itself, before the push: GitHub refuses commits whose files it doesn't have, and others take them and
// leave everyone else without the files.
import { existsSync } from "node:fs";
import path from "node:path";
import { GitError, isGitError } from "./errors.ts";
import { runNetwork } from "./network.ts";
import { locateRepo } from "./repo.ts";
import type { Git } from "./run.ts";

/** Big files, so longer than other network commands, but still with an end. */
export const LFS_TIMEOUT_MS = 30 * 60_000;

/** Whether this is Git saying that there's no `git lfs` on this computer. */
export const noLfs = (text: string) => /'lfs' is not a git command|git-lfs.*not found/i.test(text);

/** `needed`: the commit's own attributes ask for it. `maybe`: files were stored for it here once. */
async function usesLfs(git: Git, cwd: string, commit: string): Promise<"needed" | "maybe" | null> {
  const r = await git.run(["show", `${commit}:.gitattributes`], { cwd, okCodes: [0, 128] });
  if (r.code === 0 && /\bfilter=lfs\b/.test(r.stdout.toString("utf8"))) return "needed";
  const { commonDir } = await locateRepo(git, cwd);
  return existsSync(path.join(commonDir, "lfs")) ? "maybe" : null;
}

// quirk: GIT-041
/**
 * Uploads the Git LFS files of the commits a push would send. Does nothing in a repository without any.
 * Throws `lfs-failed` when one is missing or didn't go up: then nothing must be pushed.
 */
export async function pushLfs(
  git: Git,
  cwd: string,
  o: { remote: string; branch: string; commit: string; expected: string | null },
): Promise<void> {
  const uses = await usesLfs(git, cwd, o.commit);
  if (!uses) return;
  const ref = `refs/heads/${o.branch}`;
  // What Git tells the hook: the local ref and commit, then the remote's.
  const input = `${ref} ${o.commit} ${ref} ${o.expected ?? "0".repeat(o.commit.length)}\n`;
  const nothing = "so nothing was pushed.";
  try {
    const args = ["lfs", "pre-push", o.remote];
    const run = { cwd, remote: o.remote, push: true, input, timeoutMs: LFS_TIMEOUT_MS };
    await runNetwork(git, args, run);
  } catch (err) {
    if (!isGitError(err) || ["github-sign-in", "github-denied", "untrusted"].includes(err.code)) {
      throw err;
    }
    if (noLfs(err.stderr)) {
      if (uses === "maybe") return;
      const message = `This project keeps files in Git LFS, which isn't installed on this computer, ${nothing}`;
      throw new GitError("lfs-failed", message, { cause: err });
    }
    const why =
      err.code === "timeout"
        ? "Uploading the project's Git LFS files took too long,"
        : `Git LFS couldn't upload the project's files (${lastLine(err.stderr)}),`;
    throw new GitError("lfs-failed", `${why} ${nothing}`, { cause: err, stderr: err.stderr });
  }
}

const lastLine = (s: string) =>
  s
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !/^(Uploading|hint:)/.test(l))
    .at(-1)
    ?.replace(/\.$/, "") ?? "it didn't say why";
