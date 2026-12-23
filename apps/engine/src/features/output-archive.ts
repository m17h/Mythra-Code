// Where the text of outputs goes once they've ended (schema v17). While something writes, its bytes
// go to a file under `outputs/<id>/`; thousands of commands leave thousands of files, many holding
// the same text. A pass every few minutes moves them: a short text goes into the database, packed,
// a long one among the blobs, compressed. Either way its digest names it, so equal outputs share one
// copy. `outputs.digest` says an output has moved, and `read` finds it.
//
// The file goes a pass after its output moved: whoever was reading it by then has finished, and an
// engine stopped in between only leaves the next one a file to delete. A folder with no row isn't
// one of ours to touch, and neither is one that holds anything but a single log.
import { createHash } from "node:crypto";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { blobRef, packBytes, unpackBytes } from "@mythra/core";
import type { Attached } from "./base.ts";

const MINUTE = 60_000;
export const ARCHIVE = {
  firstAfterMs: 4 * MINUTE,
  everyMs: 10 * MINUTE,
  /** Not written to for this long, on top of having ended. */
  quietMs: 5 * MINUTE,
  /** Outputs per transaction. */
  batch: 50,
};
/** Text up to this long may go in the database, if it packs to no more than `PACKED_BYTES`. */
const SHORT_BYTES = 128 * 1024;
const PACKED_BYTES = 16 * 1024;

/**
 * One pass over `dir`. `isLive` says an output is still being written, `stopped` that the engine is
 * closing: it waits for the pass, so the rest is left for next time.
 */
export async function archiveOutputs(
  a: Attached,
  dir: string,
  isLive: (id: string) => boolean,
  stopped: () => boolean,
): Promise<void> {
  const ids = (await readdir(dir).catch(() => [])).filter((id) => !isLive(id));
  for (let i = 0; i < ids.length && !stopped(); i += ARCHIVE.batch) {
    const some = ids.slice(i, i + ARCHIVE.batch);
    const rows = await a.store.all<{ id: string; digest: string | null }>(
      "SELECT id, digest FROM outputs WHERE id IN (SELECT value FROM json_each(?))",
      [JSON.stringify(some)],
    );
    const moved: { id: string; digest: string; packed: Uint8Array | null }[] = [];
    for (const { id, digest } of rows) {
      if (stopped()) return;
      const folder = path.join(dir, id);
      try {
        if (digest) await rm(folder, { recursive: true, force: true });
        else {
          const text = await keep(a, folder);
          if (text) moved.push({ id, ...text });
        }
      } catch (err) {
        a.log(`output ${id} stays where it is for now`, err); // open in another program, say
      }
    }
    if (!moved.length) continue;
    await a.write((tx, at) => {
      for (const { id, digest, packed } of moved) {
        tx.write(
          packed
            ? {
                sql: "INSERT INTO output_texts (digest, packed) VALUES (?, ?) ON CONFLICT DO NOTHING",
                params: [digest, packed],
              }
            : blobRef(digest, "output", id, at, "text/plain"),
        );
        tx.write({ sql: "UPDATE outputs SET digest = ? WHERE id = ?", params: [digest, id] });
      }
    });
  }
}

/** Stores the text of a folder's log: as a blob, or in `packed` for the caller to write. */
async function keep(
  a: Attached,
  folder: string,
): Promise<{ digest: string; packed: Uint8Array | null } | null> {
  const names = await readdir(folder);
  const name = names[0];
  if (names.length !== 1 || !name?.endsWith(".log")) return null;
  const file = path.join(folder, name);
  const { size, mtimeMs } = await stat(file);
  if (a.host.ports.clock.now() - mtimeMs < ARCHIVE.quietMs) return null;
  if (size <= SHORT_BYTES) {
    const bytes = await readFile(file);
    const packed = packBytes(bytes);
    if (packed.length <= PACKED_BYTES) {
      return { digest: createHash("sha256").update(bytes).digest("hex"), packed };
    }
  }
  return { digest: (await a.host.ports.blobs.putFile(file)).digest, packed: null };
}

/** Bytes [offset, offset + length) of an output that has moved, and its whole size. */
export async function readArchived(
  a: Attached,
  digest: string,
  offset: number,
  length: number,
): Promise<{ data: Buffer; size: number }> {
  const row = await a.store.get<{ packed: Uint8Array }>(
    "SELECT packed FROM output_texts WHERE digest = ?",
    [digest],
  );
  if (!row) return a.host.ports.blobs.readRange(digest, offset, length);
  const bytes = unpackBytes(row.packed);
  return { data: bytes.subarray(offset, offset + length), size: bytes.length };
}
