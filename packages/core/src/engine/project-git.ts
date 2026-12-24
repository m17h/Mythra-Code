// Every project is a Git repository (H3): what Mythra does to a folder that isn't one yet. It makes a
// repository with a first commit, so threads get worktrees and can Land. Nothing here fails for what a
// folder is like: the project works as a plain folder then, and `problem` says what's in the way.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isGitError, type LeftOut } from "@mythra/git";
import { MAX_LEFT_OUT, type ProjectGitSetup } from "@mythra/protocol";
import type { EngineCore } from "./core.ts";
import { EngineError } from "./errors.ts";
import { whySnapshotFailed } from "./snapshot-words.ts";

export const NO_GIT =
  "Mythra needs Git, and it isn't installed on this computer. Get it from git-scm.com, then add the folder again.";
const NO_IDENTITY =
  "There's no first commit yet, because Git doesn't know who you are. Sign in to GitHub in Settings, or set your name and email in Git, then make the first commit.";
const TOO_MUCH =
  "There's too much in this folder for a first commit (over 50,000 files or 1 GB), so Mythra didn't make one. List what doesn't belong in the project in .gitignore, then make the first commit.";
const BROKEN_GIT =
  "This folder has a .git that Git can't read, so Mythra left it as it is. Threads work in the folder itself.";
const TOO_BROAD =
  "This folder holds much more than one project, so Mythra didn't make it a Git repository. Threads work in the folder itself. Add your project's own folder to get separate copies and Land.";

const nothing = (problem: string | null): ProjectGitSetup => ({
  initialized: false,
  committed: false,
  files: 0,
  wroteIgnore: false,
  leftOut: [],
  leftOutCount: 0,
  problem,
});

/** The files a commit left out, as the protocol sends them. */
export const shownLeftOut = (all: readonly LeftOut[]) => ({
  leftOut: all.slice(0, MAX_LEFT_OUT),
  leftOutCount: all.length,
});

const same = (a: string, b: string) => path.relative(a, b) === "";

/**
 * A drive, the home folder, what's above it, and the folders in it that hold everything. A repository
 * there would also take in every folder below that isn't one itself.
 */
export function tooBroad(root: string, home = homedir()): boolean {
  const down = path.relative(root, home);
  const above = down === "" || (!down.startsWith("..") && !path.isAbsolute(down));
  const holdsAll = ["Desktop", "Documents", "Downloads"].some((d) =>
    same(root, path.join(home, d)),
  );
  return above || holdsAll || same(root, path.parse(root).root);
}

/** The folder at `asked` as Git sees it: its repository's top, or the folder itself. */
export async function openFolder(core: EngineCore, asked: string) {
  const { git } = core.ports;
  try {
    // Before Git is asked: it can't start in a folder that isn't there, which looks like no Git.
    await git.realPath(asked);
    return await git.probe(asked);
  } catch (err) {
    if (isGitError(err, "spawn-failed")) {
      throw new EngineError("GIT_FAILED", NO_GIT, { cause: err });
    }
    throw new EngineError("INVALID_PARAMS", `can't open ${asked} as a project folder`, {
      cause: err,
    });
  }
}

/** Commits what's in a repository without a commit. `made`: Mythra just made it (GIT-018). */
async function firstCommit(
  core: EngineCore,
  root: string,
  made: boolean,
): Promise<ProjectGitSetup> {
  const { git, features } = core.ports;
  const out = { ...nothing(null), initialized: made };
  if (!git.firstFiles) return out;
  // quirk: GIT-018
  const unknown = (await git.hasIdentity?.(root)) === false;
  const who = unknown ? ((await features.github?.identity?.()) ?? null) : null;
  if (unknown && !who) return { ...out, problem: NO_IDENTITY };
  if (who && made) await git.fillIdentity?.(root, who);
  const first = await git.firstFiles(root, { message: `Start ${path.basename(root)}`, who });
  return {
    ...out,
    committed: first.commit !== null,
    files: first.files,
    wroteIgnore: first.wroteIgnore,
    ...shownLeftOut(first.leftOut),
    problem: first.commit === null ? TOO_MUCH : null,
  };
}

// quirk: GIT-044
/**
 * Makes `root` a repository with a first commit of its files, or gives one without a commit its first.
 * Slow for a big folder, so it runs outside the global lane, one at a time for a folder.
 */
export async function setUpGit(
  core: EngineCore,
  root: string,
  kind: "git" | "folder",
): Promise<ProjectGitSetup> {
  const { git } = core.ports;
  let made = false;
  try {
    if (kind === "folder") {
      if (tooBroad(root)) return nothing(TOO_BROAD);
      // quirk: GIT-019
      if (existsSync(path.join(root, ".git"))) return nothing(BROKEN_GIT);
      if (!git.init) return nothing(null);
      await git.init(root);
      made = true;
    }
    return await firstCommit(core, root, made);
  } catch (err) {
    core.log(`setting up Git in ${root} failed`, err);
    const what = made || kind === "git" ? "The first commit wasn't made" : "Git wasn't set up here";
    return { ...nothing(`${what}. ${whySnapshotFailed(err)}`), initialized: made };
  }
}
