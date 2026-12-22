// The rows of visuals the agent updated (`mythra_show`'s `replaces`). An update in the same turn takes the
// place the visual had. One in a later turn is shown in that turn, where you're reading, and leaves a
// line where the older one was.
import type { Item, ItemOf, Row } from "./rowTypes.ts";

type Visual = ItemOf<"visual">;
type VisualRow = Extract<Row, { kind: "visual" }>;

const firstOf = (v: Visual) => v.update?.of ?? v.id;
const inTurn = (v: Visual) => `${v.turnId} ${firstOf(v)}`;

/** Each visual's versions within one turn, oldest first. */
export function versionsInTurn(items: readonly Item[]): Map<string, Visual[]> {
  const all = new Map<string, Visual[]>();
  for (const item of items) {
    if (item.type !== "visual") continue;
    const list = all.get(inTurn(item));
    if (list) list.push(item);
    else all.set(inTurn(item), [item]);
  }
  return all;
}

/** One row per visual and turn, where the turn first showed it, with the turn's newest version. */
export function visualRow(item: Visual, all: ReadonlyMap<string, Visual[]>): Row | null {
  const versions = all.get(inTurn(item)) ?? [item];
  const latest = versions.at(-1) ?? item;
  if (versions[0] !== item) return null;
  return latest.update
    ? { kind: "visual", key: item.id, item: latest, versions }
    : { kind: "visual", key: item.id, item };
}

/** Finishes rows built turn by turn: a visual updated in a later turn is shown there. */
export function joinVersions(
  rows: readonly Row[],
  keep: (row: Row) => Row = (row) => row,
): readonly Row[] {
  const of = new Map<string, { at: number; row: VisualRow }[]>();
  let updated = false;
  rows.forEach((row, at) => {
    if (row.kind !== "visual") return;
    const first = firstOf(row.item);
    const list = of.get(first);
    if (list) {
      list.push({ at, row });
      updated = true;
    } else of.set(first, [{ at, row }]);
  });
  if (!updated) return rows;
  const out = [...rows];
  for (const list of of.values()) {
    const newest = list.at(-1);
    if (!newest || list.length < 2) continue;
    for (const { at, row } of list) {
      out[at] = keep(
        row === newest.row
          ? { ...row, versions: list.flatMap((r) => r.row.versions ?? [r.row.item]) }
          : { kind: "updated", key: row.key, item: row.item, latest: newest.row.item },
      );
    }
  }
  return out;
}
