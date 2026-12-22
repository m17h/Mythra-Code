// The timeline rebuilds only the turns that changed. A turn kept by mistake shows old text, loses a
// message or shows another turn's work, so every step here is compared with a full rebuild.
import { expect, it } from "vitest";
import { LIVE_KEY, rowList } from "./rowList.ts";
import { buildRows, type Child, type Item, type Launch, type RowInput, type Turn } from "./rows.ts";

let serial = 0;
const item = (type: string, turnId: string | null) =>
  ({ id: `itm_${++serial}`, type, turnId, text: "a", tool: "read" }) as unknown as Item;
const turn = (id: string, status: string) =>
  ({ id, status, delivery: "delivered" }) as unknown as Turn;

it("shows what a full rebuild shows, whatever changes", () => {
  let seed = 11;
  const below = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const TYPES = ["user", "assistant", "tool", "reasoning", "notice"];
  for (let run = 0; run < 20; run++) {
    const build = rowList();
    let input: Required<RowInput> = { items: [], turns: new Map(), children: [], launches: [] };
    for (let step = 0; step < 80; step++) {
      const { items, turns, children, launches } = input;
      // Mostly the newest turn, sometimes an older one that still has something to add.
      const turnId = `trn_${Math.max(0, Math.floor(step / 8) - (below(4) ? 0 : below(4)))}`;
      const added = item(TYPES[below(5)] as string, below(9) ? turnId : null);
      const change: Partial<RowInput>[] = [
        { items: [...items, added] },
        { items: [...items, added] },
        { items: [added, item("user", "trn_0"), ...items] },
        { items: items.filter((_, i) => i !== below(items.length)) },
        {
          items: items.map((x, i) => (i === items.length - 1 ? ({ ...x, text: "b" } as Item) : x)),
        },
        { turns: new Map(turns).set(turnId, turn(turnId, below(2) ? "running" : "failed")) },
        { children: [...children, { parentTurnId: turnId } as unknown as Child] },
        { launches: [...launches, { launcherTurnId: turnId } as unknown as Launch] },
      ];
      input = { ...input, ...change[below(change.length)] };
      const { rows, keyAt } = build(input);
      expect(rows).toEqual(buildRows(input));
      expect(rows.map((_, i) => keyAt(i))).toEqual(rows.map((r) => r.key));
      expect(keyAt(rows.length)).toBe(LIVE_KEY);
    }
  }
});

it("shows an updated visual once, in the turn that updated it last", () => {
  const visual = (id: string, turnId: string, update?: object) =>
    ({ id, type: "visual", turnId, title: id, update }) as unknown as Item;
  const v = (n: number, turnId: string) =>
    visual(`v${n}`, turnId, { of: "v1", version: n, replaces: `v${n - 1}` });
  const rest = { turns: new Map<string, Turn>(), children: [] };
  const shown = (items: Item[]) =>
    build({ items, ...rest }).rows.map((r) =>
      r.kind === "visual"
        ? [r.key, r.item.id, r.versions?.map((x) => x.id).join() ?? ""]
        : r.kind === "updated"
          ? [r.key, "line", r.latest.id]
          : r.kind,
    );
  const build = rowList();
  const one = [visual("v1", "trn_1"), item("assistant", "trn_1"), v(2, "trn_1")];
  // Within a turn: where it was, not again after the text.
  expect(shown(one)).toEqual([["v1", "v2", "v1,v2"], "text"]);
  const later = [...one, item("user", "trn_2"), v(3, "trn_2")];
  expect(shown(later)).toEqual([["v1", "line", "v3"], "text", "user", ["v3", "v3", "v1,v2,v3"]]);
  expect(build({ items: later, ...rest }).rows).toEqual(buildRows({ items: later, ...rest }));
});

it("leaves the rest of a long thread alone while text streams in", () => {
  const items = ["trn_1", "trn_2", "trn_3"].flatMap((id) => [
    item("user", id),
    item("tool", id),
    item("assistant", id),
  ]);
  const rest = { turns: new Map<string, Turn>(), children: [] };
  const build = rowList();
  const before = build({ items, ...rest });
  // From here on, reading an item of the first two turns is an error.
  for (const old of items.slice(0, 6)) {
    Object.defineProperty(old, "turnId", {
      get: () => {
        throw new Error("the timeline went through the whole thread");
      },
    });
  }
  const streamed = items.map((x, i) => (i === 8 ? ({ ...x, text: "a b" } as Item) : x));
  const after = build({ items: streamed, ...rest });
  // Rows are memoized on their object, and the virtualizer's layout on the key function.
  expect(after.rows.filter((r, i) => r !== before.rows[i]).map((r) => r.key)).toEqual([
    items[8]?.id,
  ]);
  expect(after.keyAt).toBe(before.keyAt);
  const grown = build({ items: [...streamed, item("assistant", "trn_3")], ...rest });
  expect(grown.keyAt).not.toBe(before.keyAt);
});
