// The change log and the command receipts, kept only as long as they're of use. Every text flush adds
// a row with its own text to `changes`, so eight busy agents write well over 100 MB an hour there.
// Nothing reads those rows again: clients get a change as it's published, and a watermark's position
// comes from the table's sequence, which outlives its rows. A day of them stays, to look into what
// happened. Receipts answer a retried command, and the protocol keeps them for 7 days (§4.1).
//
// Deleted rows leave room in the database file that the next ones use, so it stops growing.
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
};

/** One pass: removes what's older than its limit, oldest first, a batch per transaction. */
export async function collectLogGarbage(core: EngineCore, batch = LOG_GC.batch): Promise<void> {
  const before = (ms: number) => new Date(core.ports.clock.now() - ms).toISOString();
  const { store } = core;
  const remove = async (table: string, at: string, key: string, limit: string) => {
    const old = `FROM ${table} WHERE ${at} < ?`;
    while (core.state !== "stopped" && (await store.get(`SELECT 1 ${old} LIMIT 1`, [limit]))) {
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
}

export const scheduleLogGc = (core: EngineCore): Periodic =>
  periodic(core, "log gc", LOG_GC, () => collectLogGarbage(core));
