// `child.requests` (M3.12): the requests a thread's sub-agents sent to it, or that a sub-agent sent
// to its parent, in any state, oldest first. Read-only; it lets a parent's agents record tally what
// its agent allowed and denied, and a sub-agent's thread show it, after the requests have closed
// (a thread snapshot only carries open and claimed ones).
import type { Request } from "@mythra/protocol";
import { parseDocs } from "../engine/rows.ts";
import type { Store } from "../store/store.ts";

export async function routedRequests(
  store: Store,
  threadId: string,
  limit = 200,
): Promise<Request[]> {
  const rows = await store.all(
    `SELECT r.doc AS doc FROM child_requests c JOIN requests r ON r.id = c.request_id
     WHERE c.parent_thread_id = ? OR c.child_thread_id = ?
     ORDER BY r.created_at, r.id LIMIT ?`,
    [threadId, threadId, limit],
  );
  return parseDocs<Request>(rows);
}
