// What a snapshot already knows of an index with nothing staged. Between two snapshots of a checkout
// the user's index is nearly always the same file, and the same as HEAD, so `write-tree` on it and
// `read-tree` for the snapshot's own index would only answer again what they answered last time.
// Every turn waits for two snapshots, and on Windows each command is a process of 25 ms or more.
import { createHash } from "node:crypto";

export interface CleanIndex {
  /** The index file's content, hashed. */
  digest: string;
  /** HEAD's tree, which is this index's too. It can't be pruned while HEAD holds it. */
  tree: string;
  /** The index `read-tree` makes of that tree. It has no stat data, so `add` reads every file. */
  seed: Buffer;
}

const MAX_KEPT = 32;
const MAX_SEED_BYTES = 2 * 1024 * 1024;

/** By index file, the last used at the end. */
const kept = new Map<string, CleanIndex>();

export const indexDigest = (content: Uint8Array): string =>
  createHash("sha256").update(content).digest("hex");

/** What's known of this index, if it's the one last seen and HEAD still has the same tree. */
export function knownClean(
  indexFile: string,
  digest: string,
  headTree: string | null,
): CleanIndex | null {
  const known = kept.get(indexFile);
  if (!known || known.digest !== digest || known.tree !== headTree) return null;
  kept.delete(indexFile);
  kept.set(indexFile, known);
  return known;
}

export function rememberClean(indexFile: string, clean: CleanIndex): void {
  kept.delete(indexFile);
  if (clean.seed.length > MAX_SEED_BYTES) return;
  kept.set(indexFile, clean);
  for (const oldest of kept.keys()) {
    if (kept.size <= MAX_KEPT) return;
    kept.delete(oldest);
  }
}
