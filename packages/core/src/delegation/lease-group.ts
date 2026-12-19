// A shared child writes inside its parent's writer group (lifecycle.md §6, I-C4): the group is the
// topmost ancestor on the same checkout, so a parent waiting on a shared child never deadlocks on
// its own lease, and any thread outside the group is still refused.
import type { ThreadId } from "@mythra/protocol";
import type { Store } from "../store/store.ts";

export async function leaseGroupOf(store: Store, threadId: ThreadId): Promise<ThreadId> {
  const row = await store.get<{ id: string }>(
    `WITH RECURSIVE up(id, parent, checkout, n) AS (
       SELECT id, parent_thread_id, checkout_id, 0 FROM threads WHERE id = ?
       UNION ALL
       SELECT t.id, t.parent_thread_id, t.checkout_id, up.n + 1
         FROM threads t JOIN up ON t.id = up.parent
        WHERE t.checkout_id IS up.checkout AND up.n < 16
     )
     SELECT id FROM up ORDER BY n DESC LIMIT 1`,
    [threadId],
  );
  return (row?.id ?? threadId) as ThreadId;
}
