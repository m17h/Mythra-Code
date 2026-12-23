// Packs the history that isn't being written any more (schema v17): each document a few minutes old is
// looked at once, and kept packed when that's smaller. The first passes after an update work through
// everything there was. A packed row that changes after all (an undone turn's notice) is written as
// JSON again and gets its turn here again.
//
// Each row moves to the end of its table (a new rowid, which nothing reads). Packed where it is, it
// would leave its page half empty, and a page is only free again once nothing is left in it.
import { PACKED_TABLES } from "../store/sql.ts";
import type { EngineCore } from "./core.ts";
import { type Periodic, periodic } from "./periodic.ts";

const MINUTE = 60_000;
export const PACK_HISTORY = {
  firstAfterMs: 3 * MINUTE,
  everyMs: 15 * MINUTE,
  /** Streaming text is appended to its row many times a second: not until it's done. */
  olderThanMs: 10 * MINUTE,
  /** Rows per transaction: some 20 ms, so a write never waits long behind a pass. */
  batch: 250,
};

export async function packHistory(core: EngineCore, batch = PACK_HISTORY.batch): Promise<void> {
  const before = new Date(core.ports.clock.now() - PACK_HISTORY.olderThanMs).toISOString();
  for (const table of PACKED_TABLES) {
    const old = `FROM ${table} WHERE packed IS NULL AND ${table === "items" ? "at" : "created_at"} < ?`;
    const sql = `WITH old AS MATERIALIZED (
        SELECT rowid AS r, mythra_pack(body) AS p, row_number() OVER (ORDER BY rowid) AS n
          FROM (SELECT rowid, body ${old} LIMIT ?)),
        top AS MATERIALIZED (SELECT max(rowid) AS r FROM ${table})
      UPDATE ${table} SET packed = old.p, body = iif(length(old.p) > 0, '{}', body),
          rowid = top.r + old.n
        FROM old, top WHERE ${table}.rowid = old.r`;
    while (
      core.state !== "stopped" &&
      (await core.store.get(`SELECT 1 ${old} LIMIT 1`, [before]))
    ) {
      await core.store.transact({ writes: [{ sql, params: [before, batch] }] });
    }
  }
}

export const scheduleHistoryPacking = (core: EngineCore): Periodic =>
  periodic(core, "history packing", PACK_HISTORY, () => packHistory(core));
