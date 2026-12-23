// A long thread is held as a window of its latest messages (useTranscriptWindow.ts lets go of the
// older ones). This says how much of it stays, so that letting go changes nothing on screen.
import type { Item, Row } from "./rowTypes.ts";

/** As many as opening the thread brings. More stay when these don't fill `room`. */
const KEEP = 100;
/** How many more may stay so that the oldest turn is whole: its run line counts all its work. */
const WHOLE_TURN = 200;

/**
 * How many of the newest items to keep, or null to let go of none. `startOf` is a row's place in the
 * list, `end` where the last one ends, and `room` how much of the list has to stay, which is more than
 * is on screen: with less, the top would be near enough to load again what was let go.
 */
export function keepFrom(
  items: readonly Item[],
  rows: readonly Row[],
  startOf: (row: number) => number,
  { end, room }: { end: number; room: number },
): number | null {
  // Only past twice what's kept (paging.ts), so that it isn't done for every new item.
  if (items.length <= KEEP * 2) return null;
  let row = rows.length - 1;
  while (row > 0 && startOf(row) > end - room) row--;
  const at = new Map(items.map((item, i) => [item.id as string, i]));
  // A run line and a turn's other records have no item of their own: the row before them has.
  while (row > 0 && !at.has(rows[row]?.key ?? "")) row--;
  let from = Math.min(at.get(rows[row]?.key ?? "") ?? 0, items.length - KEEP);

  // A turn of hundreds of steps is cut: its run line is further up than the room, or none are let go.
  const turnId = items[from]?.turnId;
  const first = turnId ? items.findIndex((i) => i.turnId === turnId) : from;
  if (from - first <= WHOLE_TURN) from = first;
  const keep = items.length - from;
  return items.length > keep * 2 ? keep : null;
}
