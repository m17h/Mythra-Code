// Indexes the conversations there were before search came (schema v18), in the background, the latest
// used thread first and each from its newest message back. Every batch moves `before_seq` with the
// words it added, so an engine that stops in between goes on from there.
import type { EngineCore } from "../engine/core.ts";
import { type Periodic, periodic } from "../engine/periodic.ts";
import { HAS_WORDS, TEXT_ROW } from "./index-text.ts";

const MINUTE = 60_000;
export const FILL = {
  /** After the window has loaded. */
  firstAfterMs: 5_000,
  /** Only matters when a pass failed: a new thread is indexed as it's written. */
  everyMs: 10 * MINUTE,
  /** Items per transaction, tool calls included: some 10 ms, so a write never waits long. */
  batch: 200,
};

export async function fillSearch(core: EngineCore, batch = FILL.batch): Promise<void> {
  const { store } = core;
  while (core.state === "ready") {
    const next = await store.get<{ thread_id: string; before_seq: number }>(
      `SELECT s.thread_id, s.before_seq FROM search_threads s JOIN threads t ON t.id = s.thread_id
         WHERE s.before_seq > 0 ORDER BY t.updated_at DESC LIMIT 1`,
    );
    if (!next) return;
    const of = [next.thread_id, next.before_seq];
    await store.transact({
      writes: [
        {
          sql: `INSERT OR REPLACE INTO item_text (rowid, text)
            SELECT s.n * ${TEXT_ROW} + i.seq, json_extract(i.doc, '$.text')
              FROM (SELECT * FROM items WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?) i
              JOIN search_threads s ON s.thread_id = i.thread_id
              WHERE ${HAS_WORDS}`,
          params: [...of, batch],
        },
        {
          sql: `UPDATE search_threads SET before_seq = coalesce((SELECT seq FROM items
              WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT 1 OFFSET ?), 0)
            WHERE thread_id = ? AND before_seq = ?`,
          params: [...of, batch - 1, ...of],
          expectChanges: 1,
        },
      ],
    });
  }
}

export const scheduleSearchFill = (core: EngineCore): Periodic =>
  periodic(core, "search index", FILL, () => fillSearch(core));
