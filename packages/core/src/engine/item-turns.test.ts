// A thread of many short turns, reopened: every item that's loaded has its turn, or an old reply has
// no model's name and an old stop no note. Long messages must not push the answer over the frame.
import { type Item, makeId, type ThreadSnapshot, type Turn } from "@mythra/protocol";
import { afterEach, expect, it } from "vitest";
import { insertRow, type Write } from "../store/index.ts";
import { BINDING, Harness, principal } from "./testing/harness.ts";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

const at = "2026-12-22T09:00:00.000Z";
const id = (n: number) => String(n).padStart(4, "0");

/** `count` finished turns with one reply each. */
function turns(
  threadId: string,
  from: number,
  count: number,
  text: string,
  reply = "Done",
): Write[] {
  return Array.from({ length: count }, (_, i) => {
    const seq = i + 1;
    const turnId = makeId("TurnId", id(from + seq));
    const turn = {
      ...{ id: turnId, rev: 1, threadId, seq, input: { text }, origin: "user", binding: BINDING },
      ...{ runtime: { generation: 1 }, stopRequested: false, status: "completed" },
      ...{ delivery: "accepted", createdAt: at },
    };
    const itemId = makeId("ItemId", id(from + seq));
    const item = { id: itemId, threadId, turnId, seq, at, type: "assistant", text: reply };
    return [
      insertRow("turns", {
        ...{ id: turnId, rev: 1, thread_id: threadId, seq, status: "completed" },
        ...{ delivery: "accepted", origin: "user", created_at: at, doc: turn },
      }),
      insertRow("items", {
        ...{ id: itemId, thread_id: threadId, turn_id: turnId, seq, type: "assistant", at },
        doc: { ...item, streaming: false },
      }),
    ];
  }).flat();
}

it("sends each loaded item's turn, in the snapshot, a page and by item, within a frame", async () => {
  const e = await Harness.start({ turns: [] });
  h = e;
  const projectId = await e.project();
  const { threadId } = await e.newThread(projectId);
  const { threadId: wordy } = await e.newThread(projectId);
  await e.engine.store.transact({ writes: turns(threadId, 0, 130, "Go on") });
  await e.engine.store.transact({ writes: turns(wordy, 500, 40, "x".repeat(60_000)) });

  type Page = { items: Item[]; turns: Turn[] };
  const items = async (params: object) => {
    const r = await e.engine.dispatch(principal(), { method: "thread.items", params });
    if (!r.ok) throw new Error(r.error.message);
    return r.result as Page;
  };
  const complete = (p: Page | ThreadSnapshot, count: number) => {
    expect(p.items).toHaveLength(count);
    expect(p.turns.map((t) => t.id)).toEqual(p.items.map((i) => i.turnId));
  };
  complete(await e.thread(threadId), 100);
  complete(await items({ threadId, beforeSeq: 31 }), 30);
  complete(await items({ threadId, itemIds: [makeId("ItemId", id(3))] }), 1);

  expect((await e.thread(wordy)).turns).toHaveLength(20); // the last 20, as before
  expect((await items({ threadId: wordy })).turns).toHaveLength(17); // the newest, to 1 MiB
});

// Replies of 300 KB each: a hundred would be 30 MB in one frame. A page ends early instead, says
// there's more, and paging either way still gets every item once.
it("ends a page of long items early, without losing one", async () => {
  const e = await Harness.start({ turns: [] });
  h = e;
  const { threadId } = await e.newThread(await e.project());
  await e.engine.store.transact({ writes: turns(threadId, 0, 8, "Go on", "x".repeat(300_000)) });
  await e.engine.store.transact({
    writes: [
      {
        sql: "UPDATE items SET body = json_set(body, '$.text', ?) WHERE thread_id = ? AND seq = 4",
        params: ["y".repeat(1_500_000), threadId],
      },
    ],
  });
  const page = async (params: object) => {
    const r = await e.engine.dispatch(principal(), {
      method: "thread.items",
      params: { threadId, ...params },
    });
    if (!r.ok) throw new Error(r.error.message);
    const { items, hasMore } = r.result as { items: Item[]; hasMore: boolean };
    return [items.map((i) => i.seq), hasMore];
  };
  const snapshot = await e.thread(threadId);
  expect([snapshot.items.map((i) => i.seq), snapshot.itemsHasMore]).toEqual([[6, 7, 8], true]);
  expect(await page({ beforeSeq: 6 })).toEqual([[5], true]);
  expect(await page({ beforeSeq: 5 })).toEqual([[4], true]); // over the limit by itself
  expect(await page({ beforeSeq: 4 })).toEqual([[1, 2, 3], false]);
  expect(await page({ afterSeq: 4 })).toEqual([[5, 6, 7], true]);
});
