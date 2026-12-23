// A long thread is held as one unbroken stretch up to its newest item, whatever changes while older
// pages come and go. A hole in it would be history that never shows.
import { afterEach, expect, it } from "vitest";
import { connectToFake, itemOf, settle, waitFor } from "../test-support/harness.ts";
import { FakeEngine, makeItem, makeThread, makeTurn } from "../test-support/index.ts";
import type { MythraClient } from "./client.ts";
import { selectThreadItems } from "./selectors.ts";

const T = "thr_T1";
let client: MythraClient;
afterEach(() => client?.close());

const item = (seq: number, text = `${seq}`) =>
  makeItem({ id: `itm_${seq}`, threadId: T, turnId: `trn_${seq}`, seq, text });
const turn = (seq: number, status = "completed") =>
  makeTurn({ id: `trn_${seq}`, threadId: T, seq, status });

/** A thread of `count` turns with an item each, open in a client. */
async function longThread(count: number) {
  const engine = new FakeEngine();
  engine.put("thread", makeThread({ id: T }));
  for (let seq = 1; seq <= count; seq++) {
    engine.put("turn", turn(seq, seq === 5 ? "running" : "completed"));
    engine.put("item", item(seq));
  }
  ({ client } = connectToFake(engine));
  client.subscribe("thread", { threadId: T });
  await waitFor(client, (s) => s.topics.get(`thread:${T}`)?.phase === "live");
  return engine;
}

const page = () => selectThreadItems(client.store.getSnapshot(), T);
/** The first and last item held, after checking that none is missing between them. */
function held(): [number, number] {
  const seqs = page().items.map((i) => i.seq);
  const first = seqs[0] as number;
  expect(seqs).toEqual(seqs.map((_, i) => first + i));
  return [first, seqs.at(-1) as number];
}
const textOf = (seq: number) =>
  (itemOf(client.store.getSnapshot(), `itm_${seq}`) as { text?: string } | undefined)?.text;

it("leaves no hole when an item from before the loaded pages changes", async () => {
  const engine = await longThread(350);
  engine.put("item", item(20, "changed"));
  await settle();
  expect(held()).toEqual([251, 350]);
  await client.loadOlderItems(T);
  expect(held()).toEqual([151, 350]);

  // One changes and one goes while their page, read before that, is on its way.
  const before = engine.world.itemsPage(T, 151, 200);
  engine.world.itemsPage = () => before;
  const asked = client.loadOlderItems(T, 200);
  engine.put("item", item(20, "newest"));
  engine.remove("item", "itm_1");
  await asked;
  expect(textOf(20)).toBe("newest");
  expect(held()).toEqual([2, 350]);
});

it("lets go of older pages, but not while they're kept, and loads them again", async () => {
  const engine = await longThread(350);
  const letGo = client.keepItems(T);
  while (page().hasMore) await client.loadOlderItems(T, 200);
  client.trimItems(T);
  expect(held()).toEqual([1, 350]);

  letGo();
  client.trimItems(T);
  expect(held()).toEqual([251, 350]);
  expect(page()).toMatchObject({ hasMore: true, loadingOlder: false });
  const turns = client.store.getSnapshot().entities.turn;
  expect(turns.size).toBe(101); // those of the items, and the one still running
  expect(turns.has("trn_5")).toBe(true);

  // A page on its way when they go would leave a hole: it's dropped too.
  await client.loadOlderItems(T);
  await client.loadOlderItems(T);
  const late = client.loadOlderItems(T);
  client.trimItems(T);
  await late;
  engine.put("item", item(351));
  await waitFor(client, (s) => !!itemOf(s, "itm_351"));
  expect(held()).toEqual([251, 351]);
  while (page().hasMore) await client.loadOlderItems(T, 200);
  expect(held()).toEqual([1, 351]);
});
