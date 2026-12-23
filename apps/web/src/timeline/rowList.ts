// The timeline's rows, kept up to date while the transcript grows. What a row shows belongs to its
// own turn (rows.ts), so the transcript splits into parts that hold whole turns, and a part made of
// the same objects as last time keeps its rows. New text in a 10,000-item thread then rebuilds one
// turn and doesn't even look at the ones before it.
import {
  type Child,
  type Item,
  type Launch,
  type Row,
  type RowInput,
  reuse,
  type Turn,
  turnRows,
} from "./rows.ts";
import { joinVersions } from "./versionRows.ts";

/** The key of the live line, which comes after the last row. */
export const LIVE_KEY = "live";

export interface RowList {
  rows: readonly Row[];
  /**
   * A row's key by its index. The same function until a key changes: given a new one, the
   * virtualizer lays out every row again.
   */
  keyAt: (index: number) => string;
}

interface Part {
  items: readonly Item[];
  turnIds: readonly string[];
  /** Per turn in the part: what `buildRows` reads besides the items. */
  turns: readonly TurnParts[];
  rows: readonly Row[];
}
type TurnParts = [Turn | undefined, readonly Child[] | undefined, readonly Launch[] | undefined];
/** A part in the list: the index just after its last item, and after its last row. */
interface Placed {
  part: Part;
  to: number;
  rowsTo: number;
}

export function rowList(): (input: RowInput) => RowList {
  let last: RowInput = { items: [], turns: new Map(), children: [] };
  let parts: readonly Placed[] = [];
  let list: RowList = { rows: [], keyAt: () => LIVE_KEY };
  /** The rows turn by turn, before a visual updated in a later turn moved to it. */
  let single: readonly Row[] = [];
  let moved: ReadonlyMap<string, Row> = new Map();

  return (input) => {
    const kept = parts.slice(0, untouched(parts, last, input));
    const { to: start, rowsTo } = kept.at(-1) ?? { to: 0, rowsTo: 0 };
    /** The other parts, by the id of their first item. */
    const others = new Map(parts.slice(kept.length).map(({ part }) => [part.items[0]?.id, part]));
    const childrenOf = byTurn(input.children, (c) => c.parentTurnId);
    const launchesOf = byTurn(input.launches ?? [], (l) => l.launcherTurnId);
    const rows = single.slice(0, rowsTo);
    eachPart(input.items, start, (from, to, turnIds) => {
      const old = others.get(input.items[from]?.id);
      const turns = turnIds.map((turnId): TurnParts => {
        return [input.turns.get(turnId), childrenOf.get(turnId), launchesOf.get(turnId)];
      });
      const part =
        old && sameItems(old.items, input.items, from, to) && sameTurns(old.turns, turns)
          ? old
          : build(input, from, to, turnIds, turns, old);
      for (const row of part.rows) rows.push(row);
      kept.push({ part, to, rowsTo: rows.length });
    });
    const keyAt = sameKeys(list.rows, rows, rowsTo) ? list.keyAt : keysOf(rows);
    last = input;
    parts = kept;
    single = rows;
    const joined = joinVersions(rows, (row) => reuse(row, moved));
    moved = new Map(joined.flatMap((row, i) => (row === rows[i] ? [] : [[row.key, row]])));
    list = { rows: joined, keyAt };
    return list;
  };
}

/**
 * Made out here, for the virtualizer holds on to it: made inside the call that builds the list, it
 * would also hold what that call saw, such as every message of a long thread since let go.
 */
const keysOf = (rows: readonly Row[]) => (index: number) => rows[index]?.key ?? LIVE_KEY;

/** How many parts from the start stay as they are: nothing in them changed or was added to them. */
function untouched(parts: readonly Placed[], last: RowInput, now: RowInput): number {
  const { items, turns, children, launches } = now;
  if (turns !== last.turns || children !== last.children || launches !== last.launches) return 0;
  let same = 0;
  while (same < items.length && items[same] === last.items[same]) same++;
  // A turn can go on after later turns began, so an old part may get one of the new items.
  const later = new Set<unknown>(items.slice(same).map((i) => i.turnId));
  const end = parts.findIndex((p) => p.to > same || p.part.turnIds.some((id) => later.has(id)));
  return end < 0 ? parts.length : end;
}

function build(
  input: RowInput,
  from: number,
  to: number,
  turnIds: readonly string[],
  turns: readonly TurnParts[],
  old: Part | undefined,
): Part {
  const items = input.items.slice(from, to);
  const children = turns.flatMap(([, c]) => c ?? []);
  const launches = turns.flatMap(([, , l]) => l ?? []);
  const previous = old && new Map(old.rows.map((r) => [r.key, r]));
  const rows = turnRows({ items, turns: input.turns, children, launches }, previous);
  return { items, turnIds, turns, rows };
}

/**
 * Cuts the items from `start` on wherever no turn has some on both sides, so that each turn is in
 * exactly one part.
 */
function eachPart(
  items: readonly Item[],
  start: number,
  visit: (from: number, to: number, turnIds: readonly string[]) => void,
): void {
  /** The last item of each turn not in a part yet. */
  const last = new Map<string, number>();
  for (let i = start; i < items.length; i++) {
    const turnId = items[i]?.turnId;
    if (turnId && turnId !== items[i + 1]?.turnId) last.set(turnId, i);
  }
  let from = start;
  while (from < items.length) {
    const turnIds: string[] = [];
    let end = from;
    for (let i = from; i <= end; i++) {
      const turnId = items[i]?.turnId;
      const until = turnId ? last.get(turnId) : undefined;
      if (!turnId || until === undefined) continue;
      last.delete(turnId);
      turnIds.push(turnId);
      end = Math.max(end, until);
    }
    visit(from, end + 1, turnIds);
    from = end + 1;
  }
}

function byTurn<T>(all: readonly T[], turnOf: (one: T) => string): Map<string, T[]> {
  const by = new Map<string, T[]>();
  for (const one of all) {
    const list = by.get(turnOf(one));
    if (list) list.push(one);
    else by.set(turnOf(one), [one]);
  }
  return by;
}

function sameKeys(old: readonly Row[], rows: readonly Row[], from: number): boolean {
  if (old.length !== rows.length) return false;
  for (let i = from; i < rows.length; i++) if (old[i]?.key !== rows[i]?.key) return false;
  return true;
}

function sameItems(old: readonly Item[], items: readonly Item[], from: number, to: number) {
  return old.length === to - from && old.every((item, i) => item === items[from + i]);
}

const sameList = (a: readonly unknown[] = [], b: readonly unknown[] = []) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

const sameTurns = (a: readonly TurnParts[], b: readonly TurnParts[]) =>
  a.length === b.length &&
  a.every((x, i) => {
    const y = b[i] as TurnParts;
    return x[0] === y[0] && sameList(x[1], y[1]) && sameList(x[2], y[2]);
  });
