// What search reads of a conversation (schema v18): your messages and agents' replies. Not reasoning,
// tool calls or their output: that's most of a thread, and mostly other people's words. Nor what
// Mythra itself tells an agent (`childWake`).
import type { Item } from "@mythra/protocol";
import type { Write } from "../store/messages.ts";

/** An indexed message's rowid: its thread's number times this, plus its `seq`. Part of the schema. */
export const TEXT_ROW = 2 ** 24;

/** The same choice as `indexText`, for `items` as `i`. */
export const HAS_WORDS = `(i.type = 'assistant' AND json_extract(i.doc, '$.streaming') IS NOT 1
  OR i.type = 'user' AND json_extract(i.doc, '$.origin') IS NOT 'childWake')`;

/**
 * Indexes an item with its row, in the same transaction. A reply only once it's whole, never while it
 * streams. Replaces what was indexed for it before.
 */
export function indexText(item: Item): Write | null {
  const read =
    item.type === "assistant"
      ? !item.streaming
      : item.type === "user" && item.origin !== "childWake";
  if (!read) return null;
  return {
    sql: `INSERT OR REPLACE INTO item_text (rowid, text)
            SELECT n * ${TEXT_ROW} + ?, ? FROM search_threads WHERE thread_id = ?`,
    params: [item.seq, (item as { text: string }).text, item.threadId],
  };
}
