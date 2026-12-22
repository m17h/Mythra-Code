import { expect, it } from "vitest";
import { selectItem } from "./selectors.ts";
import { type EntityOf, entityIdOf, Store } from "./store.ts";

// Each thread's order is patched on every change, never rebuilt while text streams. A patch that
// went wrong would show messages out of order, twice, or not at all, or find another item by an id.
it("keeps every thread's items in order through any mix of changes", () => {
  type Item = EntityOf<"item">;
  let seed = 7;
  const below = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const store = new Store({ phase: "connecting", attempt: 0, hello: null });
  const item = (threadId: string, seq: number) => {
    const id = `${threadId}-${seq}`;
    return { type: "item" as const, id, value: { id, threadId, seq, type: "assistant", text: "" } };
  };
  const state = () => store.getSnapshot();
  /** What each thread should hold, by `seq`. */
  const model = { a: new Map<number, { text: string }>(), b: new Map<number, { text: string }>() };
  for (let n = 0; n < 400; n++) {
    const old = state();
    const before = old.threadItems;
    const [changed, other] = below(2) ? (["a", "b"] as const) : (["b", "a"] as const);
    const held = model[changed];
    store.update((tx) => {
      const upsert = (seq: number) => {
        const { type, id, value } = item(changed, seq);
        tx.upsert(changed, type, id, value);
        held.set(seq, value);
      };
      for (let op = 0; op <= below(4); op++) {
        const seq = below(60);
        const { type, id } = item(changed, seq);
        const kind = below(8);
        if (kind === 0) {
          tx.release(changed, type, id);
          held.delete(seq);
        } else if (kind === 1) upsert(seq);
        else if (kind < 7) {
          tx.appendText(id, "x");
          const was = held.get(seq);
          if (was) held.set(seq, { ...was, text: `${was.text}x` });
        } else if (below(6) === 0) {
          const page = [9, 3, 40].map((at) => item(changed, at));
          tx.replaceHolder(changed, page);
          held.clear();
          for (const { value } of page) held.set(value.seq, value);
        } else upsert(100 + 4 * n + op); // at the end, sometimes several at once
      }
    });
    for (const id of ["a", "b"] as const) {
      const inOrder = [...model[id]].sort(([a], [b]) => a - b).map(([, value]) => value);
      expect(state().threadItems.get(id) ?? []).toEqual(inOrder);
      // An id finds its own item, or nothing once it's gone, also in the state from before.
      const lists = [state(), old].map((s) => [s, s.threadItems.get(id) ?? []] as const);
      const ids = [...new Set(lists.flatMap(([, items]) => items.map((i) => i.id)))];
      for (const [s, items] of lists) {
        const found = ids.map((itemId) => selectItem(s, id, itemId));
        expect(found).toEqual(ids.map((itemId) => items.find((i) => i.id === itemId)));
      }
    }
    // The other thread's page has nothing to render.
    expect(state().threadItems.get(other)).toBe(before.get(other));
    expect((state().threadItems.get(changed) ?? []) as readonly Item[]).not.toContain(undefined);
  }
});

// Plan limits per account (M3.38): a snapshot keys an extra account's window apart from the user's
// own sign-in's, under the id the engine's deltas use, so neither overwrites the other.
it("keys an extra account's plan window apart from the user's own, as the engine does", () => {
  expect(entityIdOf("providerLimit", { provider: "claude", window: "5h" })).toBe("claude:5h");
  expect(
    entityIdOf("providerLimit", { provider: "claude", window: "5h", account: "k7q2m9xa" }),
  ).toBe("claude@k7q2m9xa:5h");
});
