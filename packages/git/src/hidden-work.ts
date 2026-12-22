// What goes with a worktree's folder that `git status` doesn't show, though its branch stays: commits
// only a detached HEAD has, a worktree somebody made inside it (Claude Code makes its own under
// `.claude/worktrees`, which projects ignore), and submodules, whose repositories are in its Git
// folder. Whatever removes a worktree without being told to discard asks this first.
// quirk: GIT-034
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { locateRepo, readBranch } from "./repo.ts";
import type { Git } from "./run.ts";

export type HiddenWork =
  | { kind: "submodules" }
  /** Its path from the worktree's folder, with `/`. */
  | { kind: "worktree"; path: string }
  /** How many no branch or tag has: a rebase, a bisect or a detached checkout leaves them. */
  | { kind: "commits"; count: number };

export async function hiddenWork(git: Git, wtPath: string): Promise<HiddenWork | null> {
  const [{ root, gitDir, commonDir }, branch] = await Promise.all([
    locateRepo(git, wtPath),
    readBranch(git, wtPath),
  ]);
  if ((await names(path.join(gitDir, "modules"))).length > 0) return { kind: "submodules" };
  const registered = path.join(commonDir, "worktrees");
  for (const name of await names(registered)) {
    const admin = path.join(registered, name);
    const dotGit = await readFile(path.join(admin, "gitdir"), "utf8").catch(() => "");
    const at = path.relative(root, path.dirname(path.resolve(admin, dotGit.trim())));
    const inside = at !== "" && !path.isAbsolute(at) && at.split(path.sep)[0] !== "..";
    if (dotGit && inside && existsSync(path.join(root, at))) {
      return { kind: "worktree", path: at.split(path.sep).join("/") };
    }
  }
  if (branch) return null; // it has all of HEAD's commits
  const named = ["--branches", "--tags", "--remotes"];
  const out = await git.text(["rev-list", "--count", "HEAD", "--not", ...named], { cwd: root });
  const count = Number.parseInt(out, 10);
  return count > 0 ? { kind: "commits", count } : null;
}

const names = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);
