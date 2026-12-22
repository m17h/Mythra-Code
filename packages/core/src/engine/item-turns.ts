// The turns a page of items belongs to, sent with it: how each one ended, how long it worked, and
// which model wrote its replies. Without them an older reply has no name (feedback cards) and an
// older stop has no note.

/**
 * Newest first, until this many bytes. A turn repeats its message, which can be long, and a page has
 * to fit in one frame (protocol.md §3.3) with its items.
 */
const BYTES = 1024 * 1024;

/** SQL for their ids. `turnIds` is a subquery with one column. */
export const turnsWithin = (turnIds: string) =>
  `SELECT id FROM (SELECT id, sum(octet_length(doc)) OVER (ORDER BY seq DESC) AS size
     FROM turns WHERE id IN (${turnIds})) WHERE size <= ${BYTES}`;
