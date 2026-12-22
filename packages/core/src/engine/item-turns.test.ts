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
function turns(threadId: string, from: number, count: number, text: string): Write[] {
  return Array.from({ length: count }, (_, i) => {
    const seq = i + 1;
    const turnId = makeId("TurnId", id(from + seq));
    const turn = {
      ...{ id: turnId, rev: 1, threadId, seq, input: { text }, origin: "user", binding: BINDING },
      ...{ runtime: { generation: 1 }, stopRequested: false, status: "completed" },
      ...{ delivery: "accepted", createdAt: at },
    };
    const itemId = makeId("ItemId", id(from + seq));
    const item = { id: itemId, threadId, turnId, seq, at, type: "assistant", text: "Done" };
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
