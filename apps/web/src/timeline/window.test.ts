// Letting go of old messages goes wrong by changing what's on screen, or by leaving so little that
// the page just let go loads again, over and over.
import { expect, it } from "vitest";
import type { Item, Row } from "./rowTypes.ts";
import { keepFrom } from "./window.ts";

/** `turns` of `each` items; every item of a "text" turn is a row, a "work" turn is one run line. */
function thread(turns: { kind: "text" | "work"; each: number }[]) {
  const items: Item[] = [];
  const rows: Row[] = [];
  turns.forEach(({ kind, each }, t) => {
    if (kind === "work") rows.push({ kind: "run", key: `run:${t}` } as Row);
    for (let n = 0; n < each; n++) {
      const item = { id: `${t}.${n}`, turnId: String(t) } as unknown as Item;
      items.push(item);
      if (kind === "text") rows.push({ kind: "text", key: item.id, item } as Row);
    }
  });
  return { items, rows };
}
const keep = ({ items, rows }: ReturnType<typeof thread>, height: number) =>
  keepFrom(items, rows, (row) => row * height, { end: rows.length * height, room: 2600 });
const text = (count: number, each = 10) =>
  Array.from({ length: count }, () => ({ kind: "text" as const, each }));

it("keeps enough to fill the room above the view, and whole turns", () => {
  expect(keep(thread(text(100)), 100)).toBe(100);
  // Rows of 20 px: 100 of them are 2,000 px, so an older page would load again at once.
  expect(keep(thread(text(100)), 20)).toBe(130);
  expect(keep(thread(text(100, 7)), 100)).toBe(105);
  // A page of messages above what opening brings isn't worth it yet.
  expect(keep(thread(text(20)), 100)).toBeNull();
});

it("cuts a turn of hundreds of steps, but never the work behind a run line near the view", () => {
  expect(keep(thread(text(1, 1000)), 100)).toBe(100);
  expect(keep(thread([...text(1), { kind: "work", each: 1000 }]), 100)).toBeNull();
});
