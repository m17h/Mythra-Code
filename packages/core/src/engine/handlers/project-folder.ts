// `project.create`'s folder (M3.16): a new empty folder under a parent the user chose, always a fresh
// Git repository with a first commit (decisions/0017). Runs before the global lane; the project row is
// written by the handler.
import { lstat, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import type { GitIdentity } from "@mythra/git";
import { EngineError } from "../errors.ts";
import type { GitPort } from "../ports.ts";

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
 * Creates `<parent>/<name>` (`newFolder`), runs `git init` in it and makes an empty first commit, so threads can
 * have worktrees from the start. A user with no Git identity gets `identity`'s, in this
 * repository's own config, so later commits here work too. `committed` is false when Git wouldn't
 * (there's no identity at all); the project is made anyway, and its threads work in the folder until
 * there's a commit. An existing target is used only when it's an empty folder, so a retry after a
 * failed `git init` works and nothing is ever adopted by accident.
 */
export async function createProjectFolder(
  git: GitPort,
  a: { parent: string; name: string },
  identity: () => Promise<GitIdentity | null>,
  log: (message: string, err: unknown) => void,
): Promise<{ folder: string; committed: boolean }> {
  if (!git.init) {
    throw new EngineError("CAPABILITY_UNSUPPORTED", "this engine can't create repositories");
  }
  const { folder: target } = await newFolder(git, a);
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
    const who = (await git.hasIdentity?.()) === false ? await identity() : null;
    if (who) await git.fillIdentity?.(target, who);
    if (!git.firstCommit) return { folder: target, committed: false };
    await git.firstCommit(target, `Start ${a.name}`);
    return { folder: target, committed: true };
  } catch (err) {
    log(`no first commit in ${target}`, err);
    return { folder: target, committed: false };
  }
}

/**
 * The empty folder `<parent>/<name>`, made unless it's there already (`made`). The parent must be absolute
 * and exist; its real path is used.
 */
export async function newFolder(
  git: GitPort,
  a: { parent: string; name: string },
): Promise<{ folder: string; made: boolean }> {
  const problem = folderNameProblem(a.name);
  if (problem) throw refuse(problem);
  if (!path.isAbsolute(a.parent)) throw refuse("choose the folder to create it in");
  // quirk: PLATFORM-010
  // realPath refuses network and device paths before touching them.
  const parent = await git.realPath(a.parent).catch((err: unknown) => {
    throw refuse(`${a.parent} doesn't exist`, err);
  });
  if (!(await lstat(parent)).isDirectory()) throw refuse(`${a.parent} isn't a folder`);
  const target = path.join(parent, a.name);
  try {
    await mkdir(target);
    return { folder: target, made: true };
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
  return { folder: target, made: false };
}
