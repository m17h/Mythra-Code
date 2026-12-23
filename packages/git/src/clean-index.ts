// What a snapshot already knows of an index with nothing staged, and of the index it fills from a
// tree. Between two snapshots of a checkout the user's index is nearly always the same file, and the
// same as HEAD, so `write-tree` on it would only answer again what it answered last time; and
// `read-tree` makes the same index of the same tree each time, in every worktree of a repository.
// Every turn waits for two snapshots, and on Windows each command is a process of 25 ms or more.
import { createHash } from "node:crypto";

const MAX_INDEXES = 256;
const MAX_SEEDS = 32;
const MAX_SEED_BYTES = 2 * 1024 * 1024;

/** Indexes with nothing staged, by file: the content's digest and HEAD's tree, which is theirs too. */
const clean = new Map<string, { digest: string; tree: string }>();
/** The index `read-tree` makes of a tree. It has no stat data, so `add` reads every file. */
const seeds = new Map<string, Buffer>();

/** `map` with `key` as its last used entry, and without the ones used longest ago past `max`. */
function keep<T>(map: Map<string, T>, key: string, value: T, max: number): void {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= max) return;
    map.delete(oldest);
  }
}

export const indexDigest = (content: Uint8Array): string =>
  createHash("sha256").update(content).digest("hex");

/** Whether this index is the one last seen with nothing staged, and HEAD still has the same tree. */
export function knownClean(indexFile: string, digest: string, headTree: string | null): boolean {
  const known = clean.get(indexFile);
  if (!known || known.digest !== digest || known.tree !== headTree) return false;
  keep(clean, indexFile, known, MAX_INDEXES);
  return true;
}

export function rememberClean(indexFile: string, digest: string, tree: string): void {
  keep(clean, indexFile, { digest, tree }, MAX_INDEXES);
}

/** By repository, whose config decides the index's format. */
const seedKey = (commonDir: string, tree: string) => `${commonDir}\0${tree}`;

export function knownSeed(commonDir: string, tree: string): Buffer | null {
  const key = seedKey(commonDir, tree);
  const seed = seeds.get(key);
  if (seed) keep(seeds, key, seed, MAX_SEEDS);
  return seed ?? null;
}

export function rememberSeed(commonDir: string, tree: string, seed: Buffer): void {
  if (seed.length <= MAX_SEED_BYTES) keep(seeds, seedKey(commonDir, tree), seed, MAX_SEEDS);
}
