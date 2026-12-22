// Where J and K go, top to bottom: every row on screen, and the heads of the folded sections, so
// nothing on the page needs a mouse.
import { nextSelection } from "./model.ts";
import { FOLDED, type InboxRow, SECTIONS, type SectionKind, type Sections } from "./order.ts";

export interface Stop {
  id: string;
  type: "row" | "fold" | "more";
  section: SectionKind;
  row?: InboxRow;
}

export const foldId = (kind: SectionKind) => `fold:${kind}`;
export const moreId = (kind: SectionKind) => `more:${kind}`;

/** A long section shows this many rows, and as many again each time it's asked for more. */
export const PAGE_ROWS = 50;

/**
 * Where the page opens: the first row that needs the user (the attempt that asks, not its task), else
 * the first; never in a fold.
 */
export function startAt(stops: readonly Stop[]): string | null {
  const rows = stops.filter((s) => s.type === "row" && !FOLDED.has(s.section));
  const asks = rows.find((s) => s.row?.section === "needs" && !s.row.attempts);
  return (asks ?? rows[0])?.id ?? null;
}

/**
 * The selection after the list changed (nextSelection). A task's attempts move together: when an
 * answer to one takes them all to another section, the selection goes on to what's next where it was,
 * another task's request for one, and only follows them when nothing there waits on the user.
 */
export function nextStop(
  before: readonly Stop[],
  selected: string | null,
  after: readonly Stop[],
): string | null {
  const now = new Map(after.map((s) => [s.id, s.section]));
  const at = before.findIndex((s) => s.id === selected);
  if (at >= 0 && !now.has(before[at]?.id ?? "")) {
    const next = before
      .slice(at + 1)
      .find((s) => !FOLDED.has(s.section) && now.get(s.id) === s.section);
    if (next) return next.id;
  }
  return nextSelection(
    before.map((s) => s.id),
    selected,
    after.map((s) => s.id),
  );
}

export function stopsOf(
  shown: Sections,
  open: ReadonlySet<SectionKind>,
  limit: ReadonlyMap<SectionKind, number>,
): Stop[] {
  const out: Stop[] = [];
  for (const section of SECTIONS) {
    const rows = shown[section];
    if (rows.length === 0) continue;
    if (FOLDED.has(section)) out.push({ id: foldId(section), type: "fold", section });
    if (FOLDED.has(section) && !open.has(section)) continue;
    const max = limit.get(section) ?? PAGE_ROWS;
    for (const row of rows.slice(0, max)) {
      for (const r of [row, ...(row.attempts ?? [])]) {
        out.push({ id: r.id, type: "row", section, row: r });
      }
    }
    if (rows.length > max) out.push({ id: moreId(section), type: "more", section });
  }
  return out;
}
