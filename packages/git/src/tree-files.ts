// Files read out of a tree by path, without a checkout: the scripts a reproduction check pins, and
// an attempt's version of them.
import { splitNul } from "./parse.ts";
import type { Git } from "./run.ts";

/**
 * The regular files among `paths` (relative to the tree's top, `/` separators) with their bytes as
 * committed, at most `maxBytes` of each. A path that's missing, a folder, a link or a submodule is
 * left out.
 */
export async function readTreeFiles(
  git: Git,
  repo: string,
  tree: string,
  paths: readonly string[],
  maxBytes: number,
): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  if (paths.length === 0) return files;
  const list = await git.run(["ls-tree", "-z", "--full-tree", tree, "--", ...paths], { cwd: repo });
  for (const line of splitNul(list.stdout)) {
    const m = /^100(?:644|755) blob ([0-9a-f]+)\t(.+)$/s.exec(line.toString("utf8"));
    if (!m?.[1] || !m[2]) continue;
    const o = { cwd: repo, maxOutputBytes: maxBytes, truncateOutput: true };
    files.set(m[2], (await git.run(["cat-file", "blob", m[1]], o)).stdout);
  }
  return files;
}
