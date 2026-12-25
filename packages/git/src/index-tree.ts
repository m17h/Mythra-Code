// The tree Git noted in an index file. Whatever fills an index from a commit (a checkout, a commit, a new
// worktree) also writes down which tree that is, and staging anything takes the note away again. `write-tree`
// answers from that note; reading it here is one process less for the first snapshot of every checkout.
// Without the note, the entries alone say which tree it is: Git only has to write that tree when the
// repository doesn't have it, and most snapshots are of files that an earlier one saw.
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { ObjectFormat } from "./known-repo.ts";

/** In an entry (version 2 and 3), before the object id: times, numbers, mode and size. */
const STAT_BYTES = 40;
const EXTENDED = 0x4000;
const NAME_LENGTH = 0xfff;
const STAGE = 0x3000;
/** In an extended entry's second flags: only announced (`git add -N`), so in no tree yet. */
const INTENT_TO_ADD = 0x2000;
const MODE_AT = 24;
/** A bigger index (some 20,000 files) is left to Git, which doesn't hold up the engine meanwhile. */
const MAX_BYTES = 2 * 1024 * 1024;
/** Git keeps an object nothing refers to for two weeks, from when it was last written. */
const FRESH_MS = 60 * 60_000;

interface Entry {
  mode: number;
  id: Buffer;
  name: Buffer;
}

/** Goes through the entries; where the extensions begin, or null when it isn't in a plain format. */
function readEntries(index: Buffer, id: number, each?: (e: Entry) => boolean): number | null {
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
    if (each) {
      const later = flags & EXTENDED ? index.readUInt16BE(flagsAt + 2) : 0;
      if (flags & STAGE || later & INTENT_TO_ADD) return null;
      const entry = {
        mode: index.readUInt32BE(at + MODE_AT),
        id: index.subarray(at + STAT_BYTES, flagsAt),
        name: index.subarray(nameAt, nameAt + length),
      };
      if (!each(entry)) return null;
    }
    // An entry ends with one to eight zeros, at a multiple of eight.
    at += (nameAt - at + length + 8) & ~7;
  }
  return at;
}

/** The tree of the whole index, or null when it has no valid note of it, or isn't in a plain format. */
export function notedTree(index: Buffer, format: ObjectFormat): string | null {
  const id = idBytes(format);
  const from = readEntries(index, id);
  return from === null ? null : readNotes(index, id, from).tree;
}

const idBytes = (format: ObjectFormat) => (format === "sha256" ? 32 : 20);

/** The extensions: the noted tree, and whether the entries are all there is. */
function readNotes(index: Buffer, id: number, start: number) {
  const end = index.length - id;
  const other = { tree: null, plain: false };
  let at = start;
  let tree: string | null = null;
  while (at + 8 <= end) {
    const name = index.toString("latin1", at, at + 4);
    const from = at + 8;
    at = from + index.readUInt32BE(at + 4);
    if (at > end) return other;
    // A split index has the rest of its entries in another file; a sparse one has folders as entries.
    if (name === "link" || name === "sdir") return other;
    if (name === "TREE") tree = rootOf(index.subarray(from, at), id);
  }
  return { tree, plain: true };
}

const SLASH = 0x2f;

/** A folder whose entries aren't all read yet. */
interface Open {
  name: Buffer;
  parts: Buffer[];
}

/**
 * The tree `git write-tree` makes of this index, worked out from its entries and written nowhere. Null
 * when Git has to say: a file has a conflict or is only announced, or the index is big or in another format.
 */
export function treeOfIndex(index: Buffer, format: ObjectFormat): string | null {
  if (index.length > MAX_BYTES) return null;
  const id = idBytes(format);
  const open: Open[] = [{ name: Buffer.alloc(0), parts: [] }];
  const add = (mode: number, name: Buffer, oid: Buffer) => {
    const head = Buffer.concat([Buffer.from(`${mode.toString(8)} `), name, Buffer.alloc(1)]);
    open.at(-1)?.parts.push(head, oid);
  };
  const close = (): Buffer => {
    const { name = Buffer.alloc(0), parts = [] } = open.pop() ?? {};
    const body = Buffer.concat(parts);
    const oid = createHash(format).update(`tree ${body.length}\0`).update(body).digest();
    if (open.length > 0) add(0o40000, name, oid);
    return oid;
  };
  // Sorted by their whole path, which is the order trees have their entries in.
  const from = readEntries(index, id, ({ mode, id: oid, name }) => {
    let at = 0;
    let depth = 1;
    for (let to = name.indexOf(SLASH); to >= 0; to = name.indexOf(SLASH, at)) {
      const folder = name.subarray(at, to);
      if (!open[depth]?.name.equals(folder)) {
        while (open.length > depth) close();
        open.push({ name: folder, parts: [] });
      }
      at = to + 1;
      depth++;
    }
    while (open.length > depth) close();
    add(mode, name.subarray(at), oid);
    return true;
  });
  if (from === null || !readNotes(index, id, from).plain) return null;
  while (open.length > 1) close();
  return close().toString("hex");
}

/**
 * Whether the repository surely has this tree with all that's in it: written lately, in a file of its
 * own. Git writes what is in a tree before the tree.
 */
export async function hasFreshTree(commonDir: string, tree: string): Promise<boolean> {
  const file = path.join(commonDir, "objects", tree.slice(0, 2), tree.slice(2));
  const at = await stat(file).then(
    (s) => s.mtimeMs,
    () => 0,
  );
  return Date.now() - at < FRESH_MS;
}

/** The first record is the top folder's: its empty name, `<entries> <folders>`, and its tree's id. */
function rootOf(notes: Buffer, id: number): string | null {
  const line = notes.indexOf(10);
  // `-1` entries: something below it was staged since.
  if (line < 0 || !/^\0\d+ \d+$/.test(notes.toString("latin1", 0, line))) return null;
  const tree = notes.subarray(line + 1, line + 1 + id);
  return tree.length === id ? tree.toString("hex") : null;
}
