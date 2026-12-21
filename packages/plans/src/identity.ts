// Which item is which (M5.1). A key names an item in one version of a plan. An anchor is what a link
// keeps to find the same item in a later version, after the plan was edited, reordered or renumbered.
// It never guesses: an item it can't be sure of comes back `ambiguous` or `changed`, and whoever
// would write to the plan asks first.
import { hash } from "./hash.ts";
import type { Plan, PlanItem } from "./types.ts";

export interface PlanAnchor {
  /** The item's ID, if it has one. */
  id?: string | undefined;
  /** Its own text then. */
  text: string;
  /** `PlanItem.digest` then: everything it said, sub-items included. */
  digest: string;
  /** Where it was: its headings and the items it was nested in. */
  place: string;
  /** Hashes of the items right before and after it there; absent at an end of the list. */
  before?: string | undefined;
  after?: string | undefined;
  /** How many other items had the same ID and words then; absent when none. */
  twins?: number | undefined;
}

export type Located =
  /** `changed`: it says something else now. `moved`: it sits somewhere else in the plan. */
  | { state: "found"; item: PlanItem; changed: boolean; moved: boolean }
  /** Several could be it, the likeliest first. */
  | { state: "ambiguous"; items: PlanItem[] }
  | { state: "missing" };

/** The longest text an anchor keeps. */
const MAX_TEXT = 1_000;
/** How alike an item without an ID must still be, between the same neighbours, to be the one edited. */
const ALIKE = 0.5;

/** Every item's key: its ID when no other item has it, else a hash of what it says. */
export function assignKeys(items: readonly Omit<PlanItem, "key">[]): PlanItem[] {
  const uses = new Map<string, number>();
  for (const { id } of items) if (id !== null) uses.set(id, (uses.get(id) ?? 0) + 1);
  const seen = new Map<string, number>();
  return items.map((item) => {
    if (item.id !== null && uses.get(item.id) === 1) return { ...item, key: item.id };
    const key = `~${mark(item)}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return { ...item, key: n === 1 ? key : `${key}.${n}` };
  });
}

function mark(item: Pick<PlanItem, "id" | "text">): string {
  return hash(`${item.id ?? ""}\n${item.text}`, 8);
}

/** Where an item sits, in words: `M1 · Engine core › M1.9`. */
export function placeOf(plan: Plan, item: PlanItem): string {
  const within: string[] = [];
  for (let at = item.parent; at !== null; ) {
    const parent = plan.items[at];
    if (!parent) break;
    within.unshift(parent.id ?? parent.text.slice(0, 80));
    at = parent.parent;
  }
  const section = item.section === null ? undefined : plan.sections[item.section];
  return [...(section?.path ?? []), ...within].join(" › ");
}

/** The items right before and after it in the same list. */
function neighbours(plan: Plan, item: PlanItem): { before?: string; after?: string } {
  const list = plan.items.filter((i) => i.parent === item.parent && i.section === item.section);
  const at = list.findIndex((i) => i.line === item.line);
  const [before, after] = [list[at - 1], list[at + 1]];
  return { ...(before && { before: mark(before) }), ...(after && { after: mark(after) }) };
}

export function anchorOf(plan: Plan, item: PlanItem): PlanAnchor {
  const twins = plan.items.filter((i) => mark(i) === mark(item)).length - 1;
  return {
    ...(item.id !== null && { id: item.id }),
    text: item.text.slice(0, MAX_TEXT),
    digest: item.digest,
    place: placeOf(plan, item),
    ...neighbours(plan, item),
    ...(twins > 0 && { twins }),
  };
}

/** Whether an item's own text is still what the anchor's said. */
export function saysSame(item: PlanItem, a: PlanAnchor): boolean {
  return item.text.slice(0, MAX_TEXT) === a.text;
}

/** The item an anchor was made from, in this version of the plan. */
export function locate(plan: Plan, a: PlanAnchor): Located {
  const says = (i: PlanItem) => saysSame(i, a);
  const there = (i: PlanItem) => placeOf(plan, i) === a.place;
  const beside = (i: PlanItem) => {
    const n = neighbours(plan, i);
    return Number(n.before === a.before) + Number(n.after === a.after);
  };
  const found = (item: PlanItem): Located => ({
    state: "found",
    item,
    changed: item.digest !== a.digest,
    moved: !there(item),
  });

  // The same words under the same ID (or both without one). Repeats are told apart by where they
  // are, by what's under them, then by what they're next to.
  let same = plan.items.filter((i) => (i.id ?? undefined) === a.id && says(i));
  // Only the others that said the same are left: this one is gone, and they aren't it.
  const others = !same.some(there) && same.length <= (a.twins ?? 0) ? same : [];
  if (others.length > 0) same = [];
  const evidence = [
    there,
    (i: PlanItem) => i.digest === a.digest,
    (i: PlanItem) => beside(i) === 2,
    (i: PlanItem) => beside(i) === 1,
  ];
  for (const fits of evidence) {
    if (same.length > 1 && same.some(fits)) same = same.filter(fits);
  }
  if (same.length === 1) return found(same[0] as PlanItem);
  if (same.length > 1) return { state: "ambiguous", items: same };

  // Its words under another ID (renumbered), or its ID with other words (edited). Both at once are
  // two different items, and only the user knows which one it is.
  const rest = plan.items.filter((i) => !others.includes(i));
  let maybe = rest.filter((i) => says(i) || (a.id !== undefined && i.id === a.id));
  if (maybe.length === 0 && a.id === undefined) {
    // An item without an ID, edited where it was: still between the same neighbours, and still
    // about the same thing. A neighbour that is still there is itself, not an edit of this one.
    maybe = rest.filter(
      (i) =>
        i.id === null &&
        there(i) &&
        beside(i) > 0 &&
        mark(i) !== a.before &&
        mark(i) !== a.after &&
        alike(i.text, a.text) >= ALIKE,
    );
  }
  if (maybe.length === 0) return { state: "missing" };
  if (maybe.length === 1) return found(maybe[0] as PlanItem);
  const score = (i: PlanItem) => Number(there(i)) * 2 + alike(i.text, a.text);
  return { state: "ambiguous", items: maybe.sort((x, y) => score(y) - score(x)) };
}

/** 1 for the same words, 0 for none in common. */
function alike(a: string, b: string): number {
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const [x, y] = [words(a), words(b)];
  if (x.size + y.size === 0) return 1;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return (2 * shared) / (x.size + y.size);
}
