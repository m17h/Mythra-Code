// What each attempt at a task was told after its first message (protocol.md §5.4a). Attempts start
// from the same request, so judging between them fairly takes knowing which one heard more.
import type { Store } from "@mythra/core";
import type { LaterInstruction, ThreadId } from "@mythra/protocol";

/** Enough to tell what was asked; the thread has the whole message. */
const TEXT_MAX = 1_000;

/**
 * The user's own words that reached the agent. Left out: the thread's first message, whatever it was;
 * what Mythra or another agent wrote (`childWake`, `delegated`, a hand-off's briefing); and a message
 * sent again (`retry`), which says nothing new.
 */
export async function laterInstructions(
  store: Store,
  taskId: string,
): Promise<ReadonlyMap<ThreadId, LaterInstruction[]>> {
  const rows = await store.all<{
    id: LaterInstruction["itemId"];
    thread_id: ThreadId;
    at: string;
    text: string;
    length: number;
  }>(
    `SELECT i.id, i.thread_id, i.at, substr(json_extract(i.doc, '$.text'), 1, ?) AS text,
        length(json_extract(i.doc, '$.text')) AS length
      FROM threads t JOIN items i ON i.thread_id = t.id JOIN turns r ON r.id = i.turn_id
      WHERE t.task_id = ? AND i.type = 'user' AND r.delivery = 'accepted'
        AND json_extract(i.doc, '$.origin') IN ('user', 'queue', 'requestChanges')
        AND i.seq > (SELECT min(f.seq) FROM items f WHERE f.thread_id = t.id AND f.type = 'user')
      ORDER BY i.seq`,
    [TEXT_MAX, taskId],
  );
  const out = new Map<ThreadId, LaterInstruction[]>();
  for (const { id, thread_id, at, text, length } of rows) {
    const told = out.get(thread_id) ?? [];
    out.set(thread_id, told);
    told.push({ itemId: id, at, text, truncated: length > TEXT_MAX });
  }
  return out;
}
