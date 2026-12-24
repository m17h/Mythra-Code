// Some files of a checkout as they are on disk, as a tree. It goes through an index of Mythra's own, so
// neither the files nor the user's index change.
import path from "node:path";
import { storing } from "./add-all.ts";
import { configEnv } from "./git-config-env.ts";
import { toGitEnvPath } from "./paths.ts";
import type { Git } from "./run.ts";
import { withScratch } from "./scratch.ts";

/** `onto`'s tree with `paths` as they are on disk in `root` (gone when they aren't there). */
export function diskTree(
  git: Git,
  root: string,
  onto: string,
  paths: readonly string[],
): Promise<string> {
  return withScratch(async (tmp) => {
    // The user's `core.safecrlf` may refuse a file for a commit; here it would only stop the copy.
    const env = {
      ...configEnv([["core.safecrlf", "false"]]),
      GIT_INDEX_FILE: toGitEnvPath(path.join(tmp, "own.index")),
    };
    await git.run(["read-tree", onto], { cwd: root, env });
    if (paths.length > 0) {
      const input = `${[...paths].sort().join("\0")}\0`;
      const args = ["update-index", "--add", "--remove", "--replace", "-z", "--stdin"];
      await storing(() => git.run(args, { cwd: root, env, input }));
    }
    return git.text(["write-tree"], { cwd: root, env });
  });
}
