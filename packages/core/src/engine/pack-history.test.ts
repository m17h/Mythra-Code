import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate } from "../store/migrate.ts";
import { DICTIONARY_1 } from "../store/pack.ts";
import { MIGRATIONS } from "../store/schema/index.ts";
import { insertRow, updateRows } from "../store/sql.ts";
import { openStore, type Store } from "../store/store.ts";
import { seedThreadWrites, tempDir } from "../store/testing/seed.ts";
import { runWrite } from "../store/tx.ts";
import type { EngineCore } from "./core.ts";
import { collectLogGarbage, LOG_GC } from "./log-gc.ts";
import { packHistory } from "./pack-history.ts";
import { appendItemText, Tx } from "./tx.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
function dir() {
  const t = tempDir();
  cleanups.push(t.cleanup);
  return t.dir;
}

// One changed byte and no conversation packed before it can be read again.
it("never changes the dictionary packed rows need", () => {
  expect(createHash("sha256").update(DICTIONARY_1).digest("hex")).toBe(
    "dbc9de38d1caeaa0eaee15d6d0ffa5e31343230610bad34fa7c0c8e6246dfdae",
  );
});

/** Runs a pass as the engine does, an hour from now. */
const inAnHour = (store: Store) => {
  const clock = { now: () => Date.now() + 3_600_000 };
  return { store, state: "ready", ports: { clock } } as unknown as EngineCore;
};
const packAll = (store: Store) => packHistory(inAnHour(store), 40);

/** What a timeline holds: rich text, emoji, half a surrogate pair, HTML, and nothing much. */
const TEXTS = [
  "",
  "ok",
  "## Done\n\n| a | b |\n|---|---|\n\n```ts\nconst x = y;\n```\n".repeat(40),
  "Größe 🎉 – 日本語テキスト “quoted” \u2028 \0 end ".repeat(30),
  `cut in half ${"🎉".repeat(200).slice(1, 300)}`,
  `<!doctype html><style>.a{color:red}</style><svg viewBox="0 0 1 1"/>${"<p>x</p>".repeat(100)}`,
];

describe("packed history", () => {
  it("a database from before reads back identical after the upgrade, and is smaller", async () => {
    const dataDir = dir();
    const dbPath = `${dataDir}/mythra.db`;
    const db = new DatabaseSync(dbPath); // as the engine opened one then: it could never shrink
    db.exec("PRAGMA journal_mode = WAL");
    const opts = { dbPath, backupDir: `${dataDir}/backups`, keepBackups: 3 };
    migrate(db, MIGRATIONS.slice(0, 16), opts);
    const { threadId, writes } = seedThreadWrites();
    for (const w of writes) runWrite(db, w.sql, w.params);
    const at = "2026-12-23T10:00:00.000Z";
    db.exec("BEGIN");
    for (let seq = 1; seq <= 90; seq++) {
      const turn = { id: `trn_${seq}`, threadId, seq, input: { text: TEXTS[seq % 6] } };
      db.prepare(
        `INSERT INTO turns (id, thread_id, seq, status, delivery, origin, created_at, doc)
         VALUES (?, ?, ?, 'completed', 'accepted', 'user', ?, ?)`,
      ).run(turn.id, threadId, seq, at, JSON.stringify(turn));
      const item = { type: "assistant", id: `itm_${seq}`, threadId, seq, text: TEXTS[seq % 6] };
      db.prepare(
        `INSERT INTO items (id, thread_id, turn_id, seq, type, at, doc)
         VALUES (?, ?, ?, ?, 'assistant', ?, ?)`,
      ).run(item.id, threadId, turn.id, seq, at, JSON.stringify(item));
      db.prepare(
        `INSERT INTO receipts (id, thread_id, task_id, turn_id, outcome, created_at, doc)
         VALUES (?, ?, 'tsk_1', ?, 'completed', ?, ?)`,
      ).run(`rcp_${seq}`, threadId, turn.id, at, JSON.stringify({ seq, files: TEXTS }));
    }
    db.exec("COMMIT");
    const all = ["items", "turns", "receipts"].map((t) => `SELECT id, doc FROM ${t} ORDER BY id`);
    const before = all.map((sql) =>
      db
        .prepare(sql)
        .all()
        .map((r) => ({ ...r })),
    );
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const size = statSync(dbPath).size;
    db.close();

    const store = await openStore({ dataDir });
    cleanups.push(() => store.close());
    expect(store.migration).toMatchObject({ from: 16 });
    expect(await Promise.all(all.map((sql) => store.all(sql)))).toEqual(before);
    await packAll(store);
    expect(await Promise.all(all.map((sql) => store.all(sql)))).toEqual(before);
    expect(await store.get("PRAGMA integrity_check")).toEqual({ integrity_check: "ok" });
    expect(await store.all("PRAGMA foreign_key_check")).toEqual([]);
    // Each row was looked at once, the bigger ones are packed, and the file shrinks.
    const { left, packed } =
      (await store.get(`SELECT count(*) FILTER (WHERE packed IS NULL) AS left,
      count(*) FILTER (WHERE length(packed) > 0) AS packed FROM items`)) as Record<string, number>;
    expect([left, packed]).toEqual([0, 60]);
    await collectLogGarbage(inAnHour(store), { ...LOG_GC, keepPages: 0 });
    await store.all("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(statSync(dbPath).size).toBeLessThan(size * 0.75);
    // A paged read has its own connection, which unpacks too.
    const cursor = await store.cursor("SELECT id, doc FROM items ORDER BY id");
    const paged: unknown[] = [];
    for await (const page of cursor) paged.push(...page);
    expect(paged).toEqual(before[0]);
  });

  it("a packed item that changes, or gets more text, is whole again and packs again", async () => {
    const store = await openStore({ dataDir: dir() });
    cleanups.push(() => store.close());
    const { threadId, writes } = seedThreadWrites();
    const row = { id: "itm_1", thread_id: threadId, seq: 1, type: "assistant" };
    const doc = { text: TEXTS[2] as string };
    const at = "2026-12-23T10:00:00.000Z";
    await store.transact({ writes: [...writes, insertRow("items", { ...row, at, doc })] });
    const kept = async () => {
      const r = await store.get("SELECT doc, length(packed) AS n FROM items");
      return { doc: JSON.parse(String(r?.doc)), packed: Number(r?.n) > 0 };
    };
    await packAll(store);
    expect(await kept()).toEqual({ doc, packed: true });
    const tx = new Tx();
    appendItemText(tx, threadId, row.id, " 🎉 more");
    await store.transact({ writes: tx.writes });
    const more = { text: `${doc.text} 🎉 more` };
    expect(await kept()).toEqual({ doc: more, packed: false });
    await packAll(store);
    expect(await kept()).toEqual({ doc: more, packed: true });
    const last = { text: TEXTS[5] };
    await store.transact({ writes: [updateRows("items", { doc: last }, { id: row.id }, 1)] });
    expect(await kept()).toEqual({ doc: last, packed: false });
  });
});
