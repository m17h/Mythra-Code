// Where J and K go, top to bottom: every row on screen, and the heads of the folded sections, so
// nothing on the page needs a mouse.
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
    for (const row of rows.slice(0, max)) out.push({ id: row.id, type: "row", section, row });
    if (rows.length > max) out.push({ id: moreId(section), type: "more", section });
  }
  return out;
}
