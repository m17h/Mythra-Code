// Search over what was said, on a real engine and on a database from before it: what's typed is never
// read as FTS5's own query language, packed history is found, archived threads aren't, and reading the
// old conversations goes on where a stopped engine left it.
import { DatabaseSync } from "node:sqlite";
import type { MessageSearchResult } from "@mythra/protocol";
import { afterEach, expect, it } from "vitest";
import type { EngineCore } from "../engine/core.ts";
import { packHistory } from "../engine/pack-history.ts";
import { BINDING, Harness, principal, until } from "../engine/testing/harness.ts";
import { migrate } from "../store/migrate.ts";
import { MIGRATIONS } from "../store/schema/index.ts";
import { insertRow } from "../store/sql.ts";
import { openStore, type Store } from "../store/store.ts";
import { seedThreadWrites, tempDir } from "../store/testing/seed.ts";
import { runWrite } from "../store/tx.ts";
import { fillSearch } from "./fill.ts";
import { searchMessages } from "./search.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

it("finds what you wrote and what the agent replied, and not in an archived thread", async () => {
  const text =
    'The **Straße** router: `foo_bar("x")` AND it\'s done.\n\n- See [notes](https://x.test)';
  const h = await Harness.start({
    turns: [
      {
        steps: [
          { op: "text", text },
          { op: "end", status: "completed" },
        ],
      },
    ],
  });
  cleanups.push(() => h.close());
  const search = async (query: string) => {
    const r = await h.engine.dispatch(principal(), {
      method: "messages.search",
      params: { query },
    });
    if (!r.ok) throw new Error(`${query}: ${r.error.message}`);
    return r.result as MessageSearchResult;
  };
  const { threadId } = await h.ok<{ threadId: string }>("chat.create", {
    binding: BINDING,
    message: { text: "Why does the café router fail?" },
  });
  await until(async () => (await h.thread(threadId)).turns[0]?.status === "completed");

  const both = await search("rout");
  expect(both.matches.map((m) => m.role).sort()).toEqual(["agent", "user"]);
  expect(both).toMatchObject({ more: 0, reading: false });
  const [mine] = (await search("CAFE rout")).matches;
  expect(mine).toMatchObject({ threadId, snippet: "Why does the café router fail?" });
  expect(mine?.marks.map(([s, e]) => mine.snippet.slice(s, e))).toEqual(["café", "rout"]);
  expect((await search('"router foo"')).matches[0]?.snippet).toBe(
    'The Straße router: foo_bar("x") AND it\'s done. See notes',
  );
  expect((await search('"foo router"')).matches).toEqual([]);

  // Words and signs that mean something to FTS5, in every place one can be while typing.
  for (const odd of [
    '"',
    "*",
    'foo"',
    '"foo',
    "foo_bar(",
    "-",
    "^",
    "text:router",
    "NEAR(",
    "\0",
    "🎉",
  ])
    for (const query of [odd, `router ${odd}`, `${odd} router`, `router${odd}`])
      await search(query);
  expect((await search('router AND "')).matches).toHaveLength(1);
  expect((await search("it's rout*")).matches).toHaveLength(1);
  expect((await search("r")).matches).toEqual([]);

  const archive = async (archived: boolean) => {
    const { thread } = await h.thread(threadId);
    await h.ok("thread.archive", { threadId, archived }, { expectRev: thread.rev });
  };
  await archive(true);
  expect((await search("router")).matches).toEqual([]);
  await archive(false);
  expect((await search("router")).matches).toHaveLength(2);
});

it("reads the packed history of an older database, going on after a restart", async () => {
  const t = tempDir();
  cleanups.push(t.cleanup);
  const dbPath = `${t.dir}/mythra.db`;
  const db = new DatabaseSync(dbPath);
  migrate(db, MIGRATIONS.slice(0, 17), { dbPath, backupDir: `${t.dir}/backups`, keepBackups: 3 });
  const { threadId, writes } = seedThreadWrites();
  for (let seq = 1; seq <= 50; seq++) {
    const text = `Message ${seq} says word${seq}. ${"And it goes on for a while. ".repeat(20)}`;
    const doc = { type: "assistant", id: `itm_${seq}`, threadId, seq, text, streaming: false };
    const at = "2026-12-23T10:00:00.000Z";
    writes.push(
      insertRow("items", { id: doc.id, thread_id: threadId, seq, type: doc.type, at, doc }),
    );
  }
  for (const w of writes) runWrite(db, w.sql, w.params);
  db.close();

  /** The engine's core as upkeep sees it, which stops after `batches`. */
  const core = (store: Store, batches = Number.POSITIVE_INFINITY) => {
    let left = batches;
    const clock = { now: () => Date.now() + 3_600_000 };
    return {
      store,
      ports: { clock },
      get state() {
        return left-- > 0 ? "ready" : "draining";
      },
    } as unknown as EngineCore;
  };
  const found = async (store: Store, query: string) => {
    const { matches, more, reading } = await searchMessages(store, { query });
    return { n: matches.length + more, reading };
  };

  const first = await openStore({ dataDir: t.dir });
  await packHistory(core(first));
  expect(await first.get("SELECT count(*) AS n FROM items WHERE length(packed) > 0")).toEqual({
    n: 50,
  });
  await fillSearch(core(first, 1), 20);
  // The newest first; the older ones aren't there yet, and the answer says so.
  expect(await found(first, "word50")).toEqual({ n: 1, reading: true });
  expect(await found(first, "word12")).toEqual({ n: 0, reading: true });
  await first.close();

  const store = await openStore({ dataDir: t.dir });
  cleanups.push(() => store.close());
  await fillSearch(core(store), 20);
  expect(await found(store, '"word12"')).toEqual({ n: 1, reading: false });
  expect(await found(store, "message")).toEqual({ n: 50, reading: false });
});
