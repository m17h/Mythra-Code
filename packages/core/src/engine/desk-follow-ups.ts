// What the Desk shows of a thread's follow-ups (followups.md §7, lifecycle.md §11): a held wake
// (child results or fired follow-ups held for Morgan, after a restart or a hold) is a bucket-1
// `childResultsHeld` entry; follow-ups still waiting ride on the thread's first entry as
// `waitingOn`, or, when the thread has none, on a bucket-4 `followUpWaiting` entry of their own.
// Sub-agents still at work whose results will wake the thread are read here too: its own run is over,
// but its work isn't.
// Read with each thread step's view and with the Desk snapshot, so both derive the same entries.
import type {
  DeskEntry,
  DeskWaitingFollowUp,
  FollowUpId,
  Thread,
  ThreadId,
} from "@mythra/protocol";
import type { Row } from "../store/messages.ts";
import type { Store } from "../store/store.ts";

interface HeldWakes {
  /** When the oldest was held. */
  since: string;
  childResults: number;
  followUps: number;
}

export interface FollowUpDesk {
  held: HeldWakes | null;
  waiting: (DeskWaitingFollowUp & { createdAt: string })[];
  /** Since when a sub-agent works whose result comes back here; null when none does. */
  agentsSince: string | null;
}

export const NO_FOLLOW_UPS: FollowUpDesk = { held: null, waiting: [], agentsSince: null };

const WHEN: Record<string, DeskWaitingFollowUp["when"]> = {
  finished: "finished",
  after_delay: "afterDelay",
  checks_passed: "checksPassed",
};

/** The three reads, for the threads `where` picks (`= ?` with one id, or `IN (<subquery>)`). */
function reads(where: string) {
  return [
    {
      sql: `SELECT parent_thread_id AS thread_id, min(updated_at) AS since,
              sum(json_array_length(task_ids)) AS tasks,
              sum(json_array_length(follow_up_ids)) AS follow_ups
            FROM parent_wakes WHERE state = 'held' AND parent_thread_id ${where}
            GROUP BY parent_thread_id`,
    },
    {
      sql: `SELECT f.id, f.owner_thread_id AS thread_id, f.thread_id AS watched, f.condition,
              f.due_at, f.created_at, coalesce(json_extract(t.doc, '$.title'), '') AS title
            FROM follow_ups f LEFT JOIN threads t ON t.id = f.thread_id
            WHERE f.status = 'waiting' AND f.owner_thread_id ${where}
            ORDER BY f.created_at, f.id`,
    },
    {
      sql: `SELECT parent_thread_id AS thread_id, min(created_at) AS since FROM delegated_tasks
            WHERE delivery != 'disposed' AND parent_thread_id ${where} AND status NOT IN
              ('completed', 'failed', 'cancelled', 'interrupted', 'launch_denied')
            GROUP BY parent_thread_id`,
    },
  ];
}

/** Reads for one thread (a step's view). */
export const followUpDeskReads = (threadId: string) =>
  reads("= ?").map((read) => ({ ...read, params: [threadId] }));

/** The same reads for every thread a subquery names (the Desk snapshot). */
export const followUpDeskReadsFor = (threadIdsSql: string) => reads(`IN (${threadIdsSql})`);

/** One thread's follow-up Desk state from the rows the reads returned. */
export function parseFollowUpDesk(
  threadId: string,
  [held = [], waiting = [], agents = []]: readonly Row[][],
): FollowUpDesk {
  const h = held.find((r) => r.thread_id === threadId);
  return {
    held: h
      ? {
          since: String(h.since),
          childResults: Number(h.tasks ?? 0),
          followUps: Number(h.follow_ups ?? 0),
        }
      : null,
    waiting: waiting
      .filter((r) => r.thread_id === threadId)
      .map((r) => ({
        followUpId: String(r.id) as FollowUpId,
        threadId: String(r.watched) as ThreadId,
        title: String(r.title) || "(thread gone)",
        when: WHEN[String(r.condition)] ?? "finished",
        ...(r.due_at ? { dueAt: String(r.due_at) } : {}),
        createdAt: String(r.created_at),
      })),
    agentsSince: (agents.find((r) => r.thread_id === threadId)?.since as string) ?? null,
  };
}

/** Reads one thread's state on its own, before a lane commit changes it (desk-refresh.ts). */
export async function readFollowUpDesk(store: Store, threadId: string): Promise<FollowUpDesk> {
  const { results } = await store.read(followUpDeskReads(threadId));
  return parseFollowUpDesk(threadId, results);
}

type Base = Omit<DeskEntry, "id" | "bucket" | "kind" | "title" | "detail" | "since" | "refs">;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Bucket 1: results held for Morgan to deliver or dismiss (`child.deliverHeld` / `dismissHeld`). */
export function heldEntry(fu: FollowUpDesk, t: Thread, base: Base): DeskEntry | null {
  const h = fu.held;
  if (!h) return null;
  const parts = [
    ...(h.childResults ? [plural(h.childResults, "sub-agent result")] : []),
    ...(h.followUps ? [plural(h.followUps, "follow-up")] : []),
  ];
  const n = h.childResults + h.followUps;
  return {
    ...base,
    id: `childResultsHeld:${t.id}`,
    bucket: 1,
    kind: "childResultsHeld",
    title: t.title,
    detail: `${parts.join(" and ") || "Results"} ${n === 1 ? "is" : "are"} held for you. Deliver or dismiss.`,
    since: h.since,
    refs: {},
  };
}

const WHEN_TEXT: Record<DeskWaitingFollowUp["when"], string> = {
  finished: "when it finishes",
  checksPassed: "when its checks pass",
  afterDelay: "at its due time",
};

/**
 * The waiting follow-ups go on the thread's first entry (lowest bucket), so a thread stays in one
 * place on the Desk; a thread with no entry gets a bucket-4 `followUpWaiting` one. Work that ended
 * unseen doesn't count: that entry goes as soon as the user looks.
 */
export function withWaiting(out: DeskEntry[], fu: FollowUpDesk, t: Thread, base: Base): void {
  if (fu.waiting.length === 0) return;
  const waitingOn = fu.waiting.map(({ createdAt: _c, ...w }) => w);
  let first: DeskEntry | undefined;
  for (const e of out) {
    if (e.kind !== "finished" && e.bucket < (first?.bucket ?? 5)) first = e;
  }
  if (first) {
    out[out.indexOf(first)] = { ...first, waitingOn };
    return;
  }
  const [one] = fu.waiting;
  out.push({
    ...base,
    id: `followUps:${t.id}`,
    bucket: 4,
    kind: "followUpWaiting",
    title: t.title,
    detail:
      fu.waiting.length === 1 && one
        ? `Waiting on “${one.title}” — ${WHEN_TEXT[one.when]}`
        : `Waiting on ${plural(fu.waiting.length, "follow-up")}`,
    since: fu.waiting[0]?.createdAt ?? t.createdAt,
    refs: {},
    waitingOn,
  });
}
