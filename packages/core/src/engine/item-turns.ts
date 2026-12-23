// A page of a thread's items (the snapshot's last ones, or `thread.items`), kept small enough to send
// whatever is in it, and the turns it belongs to, sent with it: how each one ended, how long it worked, and
// which model wrote its replies. Without them an older reply has no name (feedback cards) and an
// older stop has no note.

/** A page's items stop here too: long replies and drawings can be hundreds of KB each. */
const ITEM_BYTES = 1024 * 1024;

/** The first `limit` of `rows`, or fewer that fit in `ITEM_BYTES`, but one at least. */
export function firstPage<R extends { doc?: unknown }>(
  rows: readonly R[],
  limit: number,
): { rows: R[]; more: boolean } {
  let size = 0;
  let count = 0;
  for (const { doc } of rows.slice(0, limit)) {
    size += Buffer.byteLength(String(doc));
    if (count > 0 && size > ITEM_BYTES) break;
    count++;
  }
  return { rows: rows.slice(0, count), more: rows.length > count };
}

/**
 * Newest first, until this many bytes. A turn repeats its message, which can be long, and a page has
 * to fit in one frame (protocol.md §3.3) with its items.
 */
const BYTES = 1024 * 1024;

/** SQL for their ids. `turnIds` is a subquery with one column. */
export const turnsWithin = (turnIds: string) =>
  `SELECT id FROM (SELECT id, sum(octet_length(doc)) OVER (ORDER BY seq DESC) AS size
     FROM turns WHERE id IN (${turnIds})) WHERE size <= ${BYTES}`;
