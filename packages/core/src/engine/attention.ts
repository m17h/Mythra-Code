// What the user has and hasn't seen of a thread (product.md §2.8, lifecycle.md §11): the work that
// ended last, until they see it, and which of the entries that need them they've had in front of them.
// Kept in the store, so it survives a restart and every window agrees. Entries are known by their
// keys, never by comparing times: a clock that was set back hides nothing.
import type { DeskEntry, FinishedWork } from "@mythra/protocol";
import type { Row, Write } from "../store/messages.ts";
import { upsertRow } from "../store/sql.ts";

export interface Attention {
  /** The work that ended last, while the user hasn't seen it. */
  finished: FinishedWork | null;
  /** The keys of the entries they have seen. */
  seen: readonly string[];
}

export const NO_ATTENTION: Attention = { finished: null, seen: [] };

const FINISHED = "finished:";
export const finishedId = (work: Pick<FinishedWork, "id">) => `${FINISHED}${work.id}`;

/** One occurrence: a thread can be held again under the same id, but not since the same moment. */
const keyOf = (e: Pick<DeskEntry, "id" | "since">) => `${e.id} ${e.since}`;

export const isSeen = (a: Attention, e: Pick<DeskEntry, "id" | "since">) =>
  a.seen.includes(keyOf(e));

/** Work ended. The engine can say so twice (another check of the run failed): seen once is seen. */
export function workEnded(a: Attention, work: FinishedWork): Attention {
  return a.seen.includes(finishedId(work)) ? a : { ...a, finished: work };
}

/** The thread works again (or was reviewed, or put away), so what ended before is no news any more. */
export const workBegan = (a: Attention): Attention => (a.finished ? { ...a, finished: null } : a);

/** The user has the thread in front of them. `entries`: what it has on the Desk now. */
export function threadSeen(a: Attention, entries: readonly DeskEntry[]): Attention {
  const last = a.finished
    ? [finishedId(a.finished)]
    : a.seen.filter((k) => k.startsWith(FINISHED)).slice(0, 1);
  return { finished: null, seen: [...last, ...entries.filter((e) => e.bucket === 1).map(keyOf)] };
}

const reads = (where: string) => ({
  sql: `SELECT thread_id, finished, seen FROM thread_attention WHERE thread_id ${where}`,
});

/** The read for one thread (a step's view). */
export const attentionRead = (threadId: string) => ({ ...reads("= ?"), params: [threadId] });

/** The same read for every thread a subquery names (the Desk snapshot). */
export const attentionReadFor = (threadIdsSql: string) => reads(`IN (${threadIdsSql})`);

export function parseAttention(threadId: string, rows: readonly Row[]): Attention {
  const r = rows.find((x) => x.thread_id === threadId);
  if (!r) return NO_ATTENTION;
  return {
    finished: r.finished ? (JSON.parse(String(r.finished)) as FinishedWork) : null,
    seen: JSON.parse(String(r.seen)) as string[],
  };
}

export const attentionWrite = (threadId: string, a: Attention): Write =>
  upsertRow(
    "thread_attention",
    {
      thread_id: threadId,
      finished: a.finished ? JSON.stringify(a.finished) : null,
      seen: JSON.stringify(a.seen),
    },
    ["thread_id"],
  );
