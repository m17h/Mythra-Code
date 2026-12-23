// The change log and the command receipts, kept only as long as they're of use. Every text flush adds
// a row with its own text to `changes`, so eight busy agents write well over 100 MB an hour there.
// Nothing reads those rows again: clients get a change as it's published, and a watermark's position
// comes from the table's sequence, which outlives its rows. A day of them stays, to look into what
// happened. Receipts answer a retried command, and the protocol keeps them for 7 days (§4.1).
//
// Deleted rows leave room in the database file that the next ones use. When that comes to a good part
// of the file, the pass gives it back to the disk.
import type { EngineCore } from "./core.ts";
import { type Periodic, periodic } from "./periodic.ts";

const HOUR = 60 * 60_000;
export const LOG_GC = {
  firstAfterMs: 2 * 60_000,
  everyMs: HOUR,
  changesMs: 24 * HOUR,
  receiptsMs: 7 * 24 * HOUR,
  /** Rows per transaction, so a write never waits long behind a pass. */
  batch: 2_000,
  /** Free pages (4 KB) kept for what comes next, and how many go back to the disk at a time. */
  keepPages: 2_000,
  pagesAtATime: 1_000,
};

/**
 * One pass: removes what's older than its limit, oldest first, a batch per transaction. An engine
 * that's closing waits for it, so it ends early then.
 */
export async function collectLogGarbage(
  core: EngineCore,
  { batch, keepPages } = LOG_GC,
): Promise<void> {
  const before = (ms: number) => new Date(core.ports.clock.now() - ms).toISOString();
  const { store } = core;
  const remove = async (table: string, at: string, key: string, limit: string) => {
    const old = `FROM ${table} WHERE ${at} < ?`;
    while (core.state === "ready" && (await store.get(`SELECT 1 ${old} LIMIT 1`, [limit]))) {
      await store.transact({
        writes: [
          {
            sql: `DELETE FROM ${table} WHERE (${key}) IN (SELECT ${key} ${old} ORDER BY ${at} LIMIT ?)`,
            params: [limit, batch],
          },
        ],
      });
    }
  };
  await remove("changes", "at", "seq", before(LOG_GC.changesMs));
  await remove(
    "command_receipts",
    "applied_at",
    "principal, command_id",
    before(LOG_GC.receiptsMs),
  );
  await releasePages(core, keepPages);
}

/**
 * Shrinks the file while over a quarter of it is unused, in steps a write can come between. A step
 * does nothing in a big file from before schema v17 (`makeShrinkable` in store/tx.ts).
 */
async function releasePages(core: EngineCore, keep: number): Promise<void> {
  const count = async (what: "auto_vacuum" | "freelist_count" | "page_count") =>
    (await core.store.get<Record<string, number>>(`PRAGMA ${what}`))?.[what] ?? 0;
  if ((await count("auto_vacuum")) !== 2) return;
  const free = await count("freelist_count");
  if (free * 4 < (await count("page_count"))) return;
  for (let left = free - keep; left > 0; left -= LOG_GC.pagesAtATime) {
    if (core.state !== "ready") return;
    await core.store.all(`PRAGMA incremental_vacuum(${Math.min(left, LOG_GC.pagesAtATime)})`);
  }
}

export const scheduleLogGc = (core: EngineCore): Periodic =>
  periodic(core, "log gc", LOG_GC, () => collectLogGarbage(core));
