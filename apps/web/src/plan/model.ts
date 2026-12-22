// The board's pure parts (screens.md › Plan): which column an item is in, what can be picked with
// what, and what an agent's row says. Everything comes from what the engine read (`plan.read`), the
// threads and the Desk; the UI works out no state of its own.
import type { CallResult, EntityOf } from "@mythra/client";
import { PLAN_LIMITS } from "@mythra/protocol";
import { threadGlyph } from "../frame/threads.ts";
import { landLine } from "../receipt/land.ts";
import { GLYPH_LABEL, type GlyphKind } from "../ui/StateGlyph.tsx";
import { nameOf } from "./names.ts";

export type Board = CallResult<"plan.read">;
export type Item = Board["items"][number];
export type Link = Board["links"][number];
type Section = Board["sections"][number];

export interface TodoRow {
  item: Item;
  /** How far it's nested in the open items above it. */
  depth: number;
  /** The item it's part of, when that one isn't in this column. */
  partOf: string | null;
  /** Why it can't be sent now, or null. */
  why: string | null;
}

export interface DoneRow {
  item: Item;
  /** The thread that did it, when it was sent from here. */
  link: Link | null;
}

export interface Group<Row> {
  key: string;
  section: Section | null;
  rows: Row[];
  /** Items under the heading, open ones included. */
  total: number;
}

export interface Columns {
  todo: Group<TodoRow>[];
  /** On your branch, not ticked yet: waiting for your answer. */
  landed: Link[];
  active: Link[];
  done: Group<DoneRow>[];
}

export function columns(board: Board): Columns {
  const byItem = new Map(board.links.map((l) => [l.item, l]));
  const state = (i: Item) => byItem.get(i.key)?.state;
  // An agent has it, or did it and it isn't ticked: its link stands for it and all that's in it.
  const held = (i: Item) => state(i) === "active" || state(i) === "landed";
  const parts = board.items
    .filter((i) => state(i) === "active")
    .map((i) => ({ item: i, whole: around(board, i) }));
  const totals = new Map<number | null, number>();
  for (const i of board.items) totals.set(i.section, (totals.get(i.section) ?? 0) + 1);

  const todo = new Grouped<TodoRow>(board, totals);
  const done = new Grouped<DoneRow>(board, totals);
  const depths = new Map<Item, number>();
  for (const item of board.items) {
    if (item.checked) {
      done.add(item, { item, link: byItem.get(item.key) ?? null });
      continue;
    }
    if (held(item) || around(board, item).some(held)) continue;
    const parent = item.parent === null ? undefined : board.items[item.parent];
    const above = parent && depths.get(parent);
    const depth = above === undefined ? 0 : above + 1;
    depths.set(item, depth);
    const part = parts.find((p) => p.whole.includes(item));
    todo.add(item, {
      item,
      depth,
      partOf: parent && above === undefined ? nameOf(parent) : null,
      why: part ? `An agent has ${nameOf(part.item)}, which is part of it` : null,
    });
  }
  const place = new Map<string | null, number>(board.items.map((i, at) => [i.key, at]));
  const last = board.items.length;
  // In the plan's order, so a row stays where it is while its agent works; what left the plan is last.
  const links = [...board.links].sort(
    (a, b) => (place.get(a.item) ?? last) - (place.get(b.item) ?? last),
  );
  return {
    todo: todo.groups,
    landed: links.filter((l) => l.state === "landed"),
    active: links.filter((l) => l.state === "active"),
    done: done.groups,
  };
}

/** Rows under their headings, in the plan's order. */
class Grouped<Row> {
  readonly groups: Group<Row>[] = [];
  private readonly board: Board;
  private readonly totals: ReadonlyMap<number | null, number>;

  constructor(board: Board, totals: ReadonlyMap<number | null, number>) {
    this.board = board;
    this.totals = totals;
  }

  add(item: Item, row: Row) {
    const key = String(item.section);
    let group = this.groups.at(-1);
    if (group?.key !== key) {
      const section = item.section === null ? null : (this.board.sections[item.section] ?? null);
      group = { key, section, rows: [], total: this.totals.get(item.section) ?? 0 };
      this.groups.push(group);
    }
    group.rows.push(row);
  }
}

/** The items it's nested in, innermost first. */
function around(board: Board, item: Item): Item[] {
  const out: Item[] = [];
  for (let at = item.parent; at !== null; ) {
    const parent = board.items[at];
    if (!parent) break;
    out.push(parent);
    at = parent.parent;
  }
  return out;
}

// ── Picking ──────────────────────────────────────────────────────────────────────────────────────

/** What an item said when it was picked. A pick holds only while the plan still says that. */
export type Picks = ReadonlyMap<string, string>;

/** The picked items that can still be sent, in the plan's order. */
export function pickedItems(cols: Columns, picks: Picks): Item[] {
  return cols.todo
    .flatMap((g) => g.rows)
    .filter((r) => r.why === null && picks.get(r.item.key) === r.item.digest)
    .map((r) => r.item);
}

/**
 * `with`: it's nested in a picked item, and goes along with that one. `full`: as many are picked as
 * one dispatch takes. `why` says so in words.
 */
export type PickState =
  { state: "picked" | "free"; why: null } | { state: "with" | "full"; why: string };

export function pickState(board: Board, picked: readonly Item[], item: Item): PickState {
  if (picked.includes(item)) return { state: "picked", why: null };
  const whole = around(board, item).find((i) => picked.includes(i));
  if (whole) return { state: "with", why: `Goes with ${nameOf(whole)}` };
  const others = picked.filter((i) => !around(board, i).includes(item)).length;
  if (others < PLAN_LIMITS.batch) return { state: "free", why: null };
  return { state: "full", why: `${PLAN_LIMITS.batch} at most at once` };
}

/** Picks the item, or lets it go. An item is sent with all that's nested in it, so it replaces those. */
export function togglePick(board: Board, picked: readonly Item[], item: Item): Picks {
  const { state } = pickState(board, picked, item);
  const next =
    state === "picked"
      ? picked.filter((i) => i !== item)
      : state === "free"
        ? [...picked.filter((i) => !around(board, i).includes(item)), item]
        : picked;
  return new Map(next.map((i) => [i.key, i.digest]));
}

/** The picked items a plan that marks `[P]` doesn't mark, when several go at once. */
export function notParallel(board: Board, picked: readonly Item[]): Item[] {
  if (picked.length < 2 || !board.items.some((i) => i.parallel)) return [];
  return picked.filter((i) => !i.parallel);
}

// ── An agent's row ───────────────────────────────────────────────────────────────────────────────

/** Where the item's work stands: the thread's glyph as the sidebar has it, and a word. */
export function linkLook(
  link: Pick<Link, "state">,
  thread: EntityOf<"thread">,
  desk: readonly EntityOf<"deskEntry">[] | undefined,
): { glyph: GlyphKind | null; word: string } {
  if (link.state !== "active") {
    const target = thread.land?.target;
    return { glyph: "done", word: target ? `Landed on ${target}` : "Landed" };
  }
  const glyph = threadGlyph(thread, desk);
  if (glyph === "needs" || glyph === "working" || glyph === "queued") {
    return { glyph, word: GLYPH_LABEL[glyph] };
  }
  if (thread.land) {
    const { glyph, word } = landLine(thread.land);
    return { glyph, word };
  }
  if (glyph) return { glyph, word: GLYPH_LABEL[glyph] };
  if (thread.review === "kept") return { glyph: "done", word: "Kept, not landed" };
  return { glyph: null, word: "Idle" };
}
