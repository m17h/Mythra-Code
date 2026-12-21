// @vitest-environment happy-dom
// The plan board's rules (screens.md › Plan). They guard against offering an item an agent has
// already, by itself or inside another, and against sending what the user didn't see: a pick that
// outlives a change to its text, or an item sent both whole and in parts.
import { makeThread } from "@mythra/client/test-support";
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Todo } from "./Columns.tsx";
import {
  type Board,
  columns,
  type Item,
  type Link,
  type Picks,
  pickedItems,
  pickState,
  togglePick,
} from "./model.ts";

const item = (key: string, over: Partial<Item> = {}): Item => ({
  key,
  id: key,
  parallel: false,
  tags: [],
  checked: false,
  text: `Do ${key}`,
  digest: `${key} as it was`,
  section: null,
  parent: null,
  line: 1,
  ...over,
});
const link = (key: string, state: Link["state"]) =>
  ({
    taskId: `tsk_${key}`,
    thread: makeThread({ id: `thr_${key}` }),
    state,
    item: key,
    id: key,
    text: key,
  }) as Link;
const board = (items: Item[], links: Link[] = []): Board => ({
  path: "PLAN.md",
  title: "The plan",
  revision: "r1",
  sections: [],
  items,
  links,
  blocked: null,
});
const keys = (rows: { item: Item }[] | undefined) => rows?.map((r) => r.item.key) ?? [];

it("offers no item an agent has, nor one that's in it or holds it", () => {
  const cols = columns(
    board(
      [
        item("A"),
        item("A1", { parent: 0 }),
        item("A2", { parent: 0 }),
        item("B"),
        item("B1", { parent: 3 }),
        item("C", { checked: true }),
      ],
      // Newest first, as the engine has them.
      [link("C", "done"), link("B", "active"), link("A2", "active")],
    ),
  );
  const [todo] = cols.todo;
  expect(keys(todo?.rows)).toEqual(["A", "A1"]);
  expect(todo?.rows[0]?.why).toContain("A2");
  expect(cols.active.map((l) => l.item)).toEqual(["A2", "B"]);
  expect(keys(cols.done[0]?.rows)).toEqual(["C"]);
});

it("lets go of a pick whose text changed, and never picks an item whole and in parts", () => {
  const items = [item("A"), item("A1", { parent: 0 }), item("B")];
  const plan = board(items);
  const [a, a1, b] = items as [Item, Item, Item];
  let picks: Picks = togglePick(plan, [], a1);
  picks = togglePick(plan, pickedItems(columns(plan), picks), b);
  expect(pickedItems(columns(plan), picks)).toEqual([a1, b]);

  const edited = board([a, { ...a1, text: "Something else", digest: "changed" }, b]);
  expect(pickedItems(columns(edited), picks)).toEqual([b]);

  picks = togglePick(plan, [a1, b], a);
  expect(pickedItems(columns(plan), picks)).toEqual([a, b]);
  expect(pickState(plan, [a, b], a1).state).toBe("with");
});

let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  host.remove();
  vi.unstubAllGlobals();
});

it("walks every row with the arrows and picks the one it's on", async () => {
  const plan = board([item("A"), item("B"), item("C")]);
  const onPicks = vi.fn();
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <Todo
        listRef={createRef()}
        board={plan}
        groups={columns(plan).todo}
        picked={[]}
        blocked={false}
        onPicks={onPicks}
      />,
    ),
  );
  const press = (key: string) =>
    act(async () => {
      const init = { key, bubbles: true, cancelable: true };
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", init));
    });
  host.querySelector<HTMLElement>('[data-row][tabindex="0"]')?.focus();
  await press("ArrowDown");
  await press("ArrowDown");
  expect(document.activeElement?.textContent).toContain("Do C");
  await press(" ");
  expect(onPicks).toHaveBeenCalledWith(new Map([["C", "C as it was"]]));
  await act(async () => root.unmount());
});
