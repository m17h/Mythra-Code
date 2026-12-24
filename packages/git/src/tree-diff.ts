// What differs between two trees, by their ids. Trees never change, so neither does the answer: an undo's
// preview and the undo itself, or a landing and each of its looks, ask for the same pairs again, and on
// Windows each question is a process of 25 to 60 ms.
import type { Git } from "./run.ts";

const ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MAX_KEPT = 128;
const MAX_BYTES = 256 * 1024;

/** By both ids, the last used last. */
const kept = new Map<string, Buffer>();

/** `diff-tree --raw -z` of two trees or commits, every path on its own: a rename is two of them. */
export async function rawTreeDiff(
  git: Git,
  cwd: string,
  from: string,
  to: string,
): Promise<Buffer> {
  // A name like HEAD can be somewhere else next time.
  const key = ID.test(from) && ID.test(to) ? `${from} ${to}` : null;
  let raw = key === null ? undefined : kept.get(key);
  if (!raw) {
    const args = ["diff-tree", "-r", "-z", "--no-renames", "--no-ext-diff", "--raw", from, to];
    raw = (await git.run(args, { cwd })).stdout;
  }
  if (key !== null && raw.length <= MAX_BYTES) {
    kept.delete(key);
    kept.set(key, raw);
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
  }
  return raw;
}
