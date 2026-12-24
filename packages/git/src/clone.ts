// Cloning a repository into a new folder: without prompts, with progress, a deadline and a way to stop,
// and with its Git LFS files.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { GitError, isGitError } from "./errors.ts";
import { LFS_TIMEOUT_MS, noLfs } from "./lfs.ts";
import { runNetwork } from "./network.ts";
import { splitNul } from "./parse.ts";
import type { Git } from "./run.ts";

export interface CloneProgress {
  step: "connecting" | "downloading" | "unpacking" | "files" | "largeFiles";
  /** Of this step; null while Git doesn't say. */
  percent: number | null;
}

/** For the whole clone; one that stands still ends much sooner (`http.lowSpeedTime`). */
const CLONE_TIMEOUT_MS = 60 * 60_000;

const STEPS: readonly [RegExp, CloneProgress["step"]][] = [
  [/Receiving objects:\s+(\d+)%/g, "downloading"],
  [/Resolving deltas:\s+(\d+)%/g, "unpacking"],
  [/Updating files:\s+(\d+)%/g, "files"],
];

/** What the newest of Git's progress lines in `text` says. */
export function cloneProgress(text: string): CloneProgress | null {
  let last: { at: number; progress: CloneProgress } | null = null;
  for (const [re, step] of STEPS) {
    for (const m of text.matchAll(re)) {
      if (!last || m.index > last.at) {
        last = { at: m.index, progress: { step, percent: Number(m[1]) } };
      }
    }
  }
  return last?.progress ?? null;
}

// quirk: GIT-042
/**
 * Clones `url` into `target`, an empty folder that nobody else uses. Gives why its Git LFS files aren't
 * there, or null; a clone without them is still a clone. When it throws, what's in `target` is the
 * caller's to remove.
 */
export async function cloneRepository(
  git: Git,
  o: { url: string; target: string; signal: AbortSignal; onProgress(p: CloneProgress): void },
): Promise<{ lfsProblem: string | null }> {
  const { target, url, signal } = o;
  o.onProgress({ step: "connecting", percent: null });
  const args = ["clone", "--progress", "--origin", "origin", "--", url, target];
  try {
    await runNetwork(git, args, {
      cwd: path.dirname(target),
      url,
      signal,
      timeoutMs: CLONE_TIMEOUT_MS,
      // The large files come after, in one go: one that can't be had would fail the whole clone.
      env: {
        GIT_LFS_SKIP_SMUDGE: "1",
        GIT_HTTP_LOW_SPEED_LIMIT: "1",
        GIT_HTTP_LOW_SPEED_TIME: "120",
      },
      onStderr: (text) => {
        const now = cloneProgress(text);
        if (now) o.onProgress(now);
      },
    });
  } catch (err) {
    if (!isGitError(err, "git-failed")) throw err;
    // After "Cloning into" and the progress; the first `fatal:` is the reason.
    const why = /^(?:fatal|error): (.+)$/m.exec(err.stderr.replaceAll("\r", "\n"))?.[1];
    throw new GitError("git-failed", `Git said: ${why ?? "it couldn't clone the repository"}`, {
      cause: err,
      stderr: err.stderr,
    });
  }
  if (!(await wantsLfs(git, target))) return { lfsProblem: null };
  o.onProgress({ step: "largeFiles", percent: null });
  try {
    // Sets the filters and hooks up in this repository, for a computer where nobody ran it.
    await git.run(["lfs", "install", "--local"], { cwd: target, signal });
    const run = {
      cwd: target,
      remote: "origin",
      inPlace: true,
      signal,
      timeoutMs: LFS_TIMEOUT_MS,
    };
    await runNetwork(git, ["lfs", "pull", "origin"], run);
    return { lfsProblem: null };
  } catch (err) {
    if (!isGitError(err) || err.code === "aborted") throw err;
    const lfsProblem = noLfs(err.stderr)
      ? "This repository keeps large files in Git LFS, which isn't installed on this computer, so the project has only pointers to them. Install Git LFS, then run git lfs install and git lfs pull in the project's folder."
      : "The repository's large files (Git LFS) couldn't be downloaded, so the project has only pointers to them. To try again, run git lfs pull in the project's folder.";
    return { lfsProblem };
  }
}

/** Whether any `.gitattributes` of what was cloned asks for Git LFS. */
async function wantsLfs(git: Git, cwd: string): Promise<boolean> {
  // A repository without a commit has no HEAD.
  const r = await git.run(["ls-tree", "-r", "-z", "--name-only", "HEAD"], {
    cwd,
    okCodes: [0, 128],
  });
  if (r.code !== 0) return false;
  for (const name of splitNul(r.stdout).map((b) => b.toString("utf8"))) {
    if (path.posix.basename(name) !== ".gitattributes") continue;
    const text = await readFile(path.join(cwd, name), "utf8").catch(() => "");
    if (/\bfilter=lfs\b/.test(text)) return true;
  }
  return false;
}
