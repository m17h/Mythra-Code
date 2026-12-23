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
  const args = ["ls-tree", "-z", "-l", "--full-tree", tree, "--", ...paths];
  const small: { path: string; oid: string; size: number }[] = [];
  for (const line of splitNul((await git.run(args, { cwd: repo })).stdout)) {
    const m = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t(.+)$/s.exec(line.toString("utf8"));
    if (!m?.[1] || !m[2] || !m[3]) continue;
    const size = Number(m[2]);
    if (size <= maxBytes) small.push({ path: m[3], oid: m[1], size });
    else {
      const o = { cwd: repo, maxOutputBytes: maxBytes, truncateOutput: true };
      files.set(m[3], (await git.run(["cat-file", "blob", m[1]], o)).stdout);
    }
  }
  if (small.length === 0) return files;
  // One command for all of them: `<id> blob <size>`, a newline, the bytes, a newline, for each.
  const all = await git.run(["cat-file", "--batch"], {
    cwd: repo,
    input: small.map((f) => `${f.oid}\n`).join(""),
    maxOutputBytes: Number.MAX_SAFE_INTEGER,
  });
  let at = 0;
  for (const f of small) {
    const start = all.stdout.indexOf(10, at) + 1;
    at = start + f.size + 1;
    files.set(f.path, all.stdout.subarray(start, start + f.size));
  }
  return files;
}
