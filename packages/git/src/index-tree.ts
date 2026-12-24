// The tree Git noted in an index file. Whatever fills an index from a commit (a checkout, a commit, a new
// worktree) also writes down which tree that is, and staging anything takes the note away again. `write-tree`
// answers from that note; reading it here is one process less for the first snapshot of every checkout.
import type { ObjectFormat } from "./known-repo.ts";

/** In an entry (version 2 and 3), before the object id: times, numbers, mode and size. */
const STAT_BYTES = 40;
const EXTENDED = 0x4000;
const NAME_LENGTH = 0xfff;

/** The tree of the whole index, or null when it has no valid note of it, or isn't in a plain format. */
export function notedTree(index: Buffer, format: ObjectFormat): string | null {
  const id = format === "sha256" ? 32 : 20;
  if (index.length < 12 + id || index.toString("latin1", 0, 4) !== "DIRC") return null;
  const version = index.readUInt32BE(4);
  if (version !== 2 && version !== 3) return null;
  // The checksum is last.
  const end = index.length - id;
  let at = 12;
  for (let left = index.readUInt32BE(8); left > 0; left--) {
    const flagsAt = at + STAT_BYTES + id;
    if (flagsAt + 4 > end) return null;
    const flags = index.readUInt16BE(flagsAt);
    const nameAt = flagsAt + (flags & EXTENDED ? 4 : 2);
    const short = flags & NAME_LENGTH;
    const length = short === NAME_LENGTH ? index.indexOf(0, nameAt) - nameAt : short;
    if (length < 0) return null;
    // An entry ends with one to eight zeros, at a multiple of eight.
    at += (nameAt - at + length + 8) & ~7;
  }
  let tree: string | null = null;
  while (at + 8 <= end) {
    const name = index.toString("latin1", at, at + 4);
    const from = at + 8;
    at = from + index.readUInt32BE(at + 4);
    if (at > end) return null;
    // A split index has the rest of its entries in another file; a sparse one has folders as entries.
    if (name === "link" || name === "sdir") return null;
    if (name === "TREE") tree = rootOf(index.subarray(from, at), id);
  }
  return tree;
}

/** The first record is the top folder's: its empty name, `<entries> <folders>`, and its tree's id. */
function rootOf(notes: Buffer, id: number): string | null {
  const line = notes.indexOf(10);
  // `-1` entries: something below it was staged since.
  if (line < 0 || !/^\0\d+ \d+$/.test(notes.toString("latin1", 0, line))) return null;
  const tree = notes.subarray(line + 1, line + 1 + id);
  return tree.length === id ? tree.toString("hex") : null;
}
