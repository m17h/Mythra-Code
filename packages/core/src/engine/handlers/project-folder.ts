// `project.create`'s folder (M3.16): a new empty folder under a parent the user chose, always a fresh
// Git repository with a first commit, and optionally a private one on GitHub (decisions/0017). Runs before the global
// lane; the project row is written by the handler.
import { lstat, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { createPrivateRepo, pushFirstCommit } from "@mythra/git";
import type { ProjectGitHub } from "@mythra/protocol";
import { EngineError } from "../errors.ts";
import type { GitPort, LandTools } from "../ports.ts";

const refuse = (message: string, cause?: unknown) =>
  new EngineError("INVALID_PARAMS", message, cause === undefined ? {} : { cause });

/** Device names Windows reserves, with or without an extension. */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** Why `name` can't be one folder's name on Windows, macOS or Linux, or null. */
export function folderNameProblem(name: string): string | null {
  if (name !== name.trim()) return "the name can't start or end with a space";
  if (name === "." || name === "..") return "choose another name";
  if (/[<>:"/\\|?*\p{Cc}]/u.test(name)) return "a folder name can't contain < > : \" / \\ | ? *";
  if (name.endsWith(".")) return "the name can't end with a dot";
  if (RESERVED.test(name)) return `${name} is a name Windows keeps for itself`;
  return null;
}

/**
 * Creates `<parent>/<name>`, runs `git init` in it and makes an empty first commit, so threads can
 * have worktrees from the start. `committed` is false when Git wouldn't (the user has no name and
 * email set); the project is made anyway, and its threads work in the folder until there's a commit.
 * The parent must be absolute and exist; its real path is used, so the new folder is where it looks. An existing target is used only when it's an
 * empty folder, so a retry after a failed `git init` works and nothing is ever adopted by accident.
 */
export async function createProjectFolder(
  git: GitPort,
  a: { parent: string; name: string },
  log: (message: string, err: unknown) => void,
): Promise<{ folder: string; committed: boolean }> {
  const problem = folderNameProblem(a.name);
  if (problem) throw refuse(problem);
  if (!path.isAbsolute(a.parent)) throw refuse("choose the folder to create it in");
  if (!git.init) {
    throw new EngineError("CAPABILITY_UNSUPPORTED", "this engine can't create repositories");
  }
  // quirk: PLATFORM-010
  // realPath refuses network and device paths before touching them.
  const parent = await git.realPath(a.parent).catch((err: unknown) => {
    throw refuse(`${a.parent} doesn't exist`, err);
  });
  if (!(await lstat(parent)).isDirectory()) throw refuse(`${a.parent} isn't a folder`);
  const target = path.join(parent, a.name);
  try {
    await mkdir(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
      throw refuse(`can't create ${target}`, err);
    }
    const s = await lstat(target);
    if (!s.isDirectory() || s.isSymbolicLink()) throw refuse(`${target} already exists`);
    if ((await readdir(target)).length > 0) {
      throw refuse(`${target} already exists and isn't empty; add it as a project instead`);
    }
  }
  await git.init(target).catch((err: unknown) => {
    throw new EngineError("GIT_FAILED", `git init failed in ${target}`, {
      cause: err,
      details: {
        command: "git init",
        stderrTail: String((err as Error).message ?? err).slice(-2000),
      },
    });
  });
  try {
    if (!git.firstCommit) return { folder: target, committed: false };
    await git.firstCommit(target, `Start ${a.name}`);
    return { folder: target, committed: true };
  } catch (err) {
    log(`no first commit in ${target}`, err);
    return { folder: target, committed: false };
  }
}

/**
 * Makes the private GitHub repository for a new project's folder, pushes the first commit to it, and
 * says what became of both.
 */
export async function createProjectRepo(
  tools: LandTools,
  made: { folder: string; committed: boolean },
  name: string,
): Promise<ProjectGitHub> {
  const r = await createPrivateRepo(tools.gh, made.folder, name);
  if (r.state === "unsure") {
    const problem = `GitHub didn't answer, so ${name} may or may not have been made. Look on GitHub before you make it again.`;
    return { state: "unsure", url: null, problem };
  }
  if (r.state === "created") {
    const created = (problem: string | null): ProjectGitHub => ({
      state: "created",
      url: r.url,
      problem,
    });
    if (!r.connected) {
      return created(
        `${name} is on GitHub, but the project's folder couldn't be connected to it, so nothing was pushed.`,
      );
    }
    if (!made.committed) {
      return created(
        `${name} is on GitHub, but it's empty: the project has no commits yet, so there was nothing to push.`,
      );
    }
    const pushed = await pushFirstCommit(tools.git, made.folder, { url: r.url });
    if (pushed === "pushed") return created(null);
    const what =
      pushed === "failed"
        ? "the project's first commit wasn't pushed to it"
        : "pushing the project's first commit took too long, so it may still be empty";
    return created(
      `${name} is on GitHub, but ${what}. To push it, run git push -u origin HEAD in the project's folder.`,
    );
  }
  const why = {
    taken: `You already have a repository named ${name} on GitHub.`,
    signedOut: "The GitHub CLI isn't signed in. Run gh auth login in a terminal.",
    offline: "GitHub couldn't be reached. Check your internet connection.",
    missing: r.text,
    other: `GitHub's answer: ${r.text}`,
  };
  return { state: "notCreated", url: null, problem: why[r.reason] };
}
