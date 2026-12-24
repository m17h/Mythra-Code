// The Desk (protocol.md §5.10, lifecycle.md §11): derived from each thread's state, never stored.
// The same function feeds the `desk` snapshot and the per-step deltas, so they can't disagree.
// Bucket 1 needs you (requests, holds, held results), 2 failed checks, 3 ready to review, 4 running.
// Work that ended unseen is an entry of its own (`finished`, attention.ts), which is what the Inbox lists;
// `checksFailed` and `readyToReview` stay for as long as the attempt is unreviewed, for the sidebar's glyphs.
// Waiting follow-ups ride on the thread's first entry (desk-follow-ups.ts).
import {
  attemptTitle,
  type Checkout,
  type DeskEntry,
  type FinishedWork,
  type HostId,
  type Project,
  type QueueEntry,
  type Request,
  type Thread,
  type Turn,
} from "@mythra/protocol";
import { type Attention, finishedId, isSeen, NO_ATTENTION } from "./attention.ts";
import { type FollowUpDesk, heldEntry, NO_FOLLOW_UPS, withWaiting } from "./desk-follow-ups.ts";
import { EMPTY_REVIEW, failedChecks, isChecking, type ReviewView, reviewDetail } from "./review.ts";

export interface DeskInput {
  thread: Thread;
  project: Project;
  checkout: Checkout | null;
  activeTurn: Turn | null;
  requests: readonly Request[];
  queue: readonly QueueEntry[];
  review?: ReviewView;
  /** Held wakes and waiting follow-ups this thread owns (absent: none). */
  followUps?: FollowUpDesk;
  /** What ended unseen, and what the user has seen (absent: nothing). */
  attention?: Attention;
}

const RUNNING = new Set(["queued", "starting", "running", "stopping"]);

/** Why a queued message waits for the user (lifecycle.md §4.2). */
const QUEUE_HOLD: Record<NonNullable<QueueEntry["hold"]>["reason"], string> = {
  contextChanged: "the thread's settings changed since it was written",
  priorTurnNotCompleted: "the turn before it didn't finish",
  spendingLimit: "a spending limit was reached",
  engineRestart: "Mythra restarted before it was sent",
  deliveryUnknown: "the agent may have it already",
};

function requestDetail(r: Request): string {
  const p = r.prompt;
  if (p.kind === "approval") return p.title;
  if (p.kind === "question") return p.questions[0]?.text ?? "A question";
  if (p.kind === "childLaunch") return `Launch ${p.provider} · ${p.model}`;
  return p.action === "save" ? "Save commands for Run" : `Run ${p.action}`;
}

export function deskEntriesFor(v: DeskInput, hostId: HostId): DeskEntry[] {
  const t = { ...v.thread, title: attemptTitle(v.thread) };
  if (t.state !== "open" || v.project.state === "removed") return [];
  const base = { hostId, projectId: t.projectId, taskId: t.taskId, threadId: t.id };
  const out: DeskEntry[] = [];
  const turn = v.activeTurn;

  if (turn?.status === "unresolved") {
    out.push({
      ...base,
      id: `deliveryUnknown:${t.id}`,
      bucket: 1,
      kind: "deliveryUnknown",
      title: t.title,
      detail: "Mythra can't tell whether the agent got a message",
      since: turn.endedAt ?? turn.startedAt ?? turn.createdAt,
      refs: { turnId: turn.id },
    });
  }
  for (const r of v.requests) {
    // A sub-agent's request goes to its parent agent, never to the Desk (decisions/0006).
    if (r.state !== "open" || r.routedTo) continue;
    out.push({
      ...base,
      id: `request:${r.id}`,
      bucket: 1,
      kind: r.kind,
      title: t.title,
      detail: requestDetail(r),
      since: r.createdAt,
      refs: { requestId: r.id, turnId: r.turnId },
    });
  }
  const hold = t.hold;
  if (hold?.reason === "checkoutQuarantined") {
    out.push({
      ...base,
      id: `checkoutQuarantined:${t.id}`,
      bucket: 1,
      kind: "checkoutQuarantined",
      title: t.title,
      detail: "A provider from before the engine restart may still be writing to this checkout.",
      since: hold.since,
      refs: t.checkoutId ? { checkoutId: t.checkoutId } : {},
    });
  } else if (hold && hold.reason !== "deliveryUnknown") {
    const restarted = turn
      ? "Mythra restarted before the agent got a message"
      : "On hold since Mythra restarted";
    out.push({
      ...base,
      id: `held:${t.id}`,
      bucket: 1,
      kind: "queueHeld",
      title: t.title,
      detail: hold.reason === "engineRestart" ? restarted : "Held until the provider is available.",
      since: hold.since,
      refs: hold.turnId ? { turnId: hold.turnId } : {},
    });
  }
  const head = v.queue[0];
  if (head?.state === "held" && head.hold) {
    const spending = head.hold.reason === "spendingLimit";
    out.push({
      ...base,
      id: `queueHeld:${head.id}`,
      bucket: 1,
      kind: spending ? "spendingLimit" : "queueHeld",
      title: t.title,
      detail: `A queued message waits: ${QUEUE_HOLD[head.hold.reason]}`,
      since: head.createdAt,
      refs: { queueEntryId: head.id, ...(head.hold.budgetId && { budgetId: head.hold.budgetId }) },
    });
  }
  const fu = v.followUps ?? NO_FOLLOW_UPS;
  const held = heldEntry(fu, t, base);
  if (held) out.push(held);
  const attention = v.attention ?? NO_ATTENTION;
  out.forEach((e, i) => {
    if (isSeen(attention, e)) out[i] = { ...e, seen: true };
  });
  // A sub-agent's work and result go to its parent agent, which reports back in the parent
  // thread: a sub-agent never shows on the Inbox as running or ready to review (feedback rule 17).
  // Ten agents would otherwise be ten rows of work the user never asked to review.
  if (t.lineage.kind === "child") return out;
  const review = v.review ?? EMPTY_REVIEW;
  // Bucket 4 follows the thread's activity, and needing the user outranks running (§11).
  const needsYou = out.some((e) => e.bucket === 1);
  if (!needsYou && turn && RUNNING.has(turn.status)) {
    out.push({
      ...base,
      id: `running:${t.id}`,
      bucket: 4,
      kind: "running",
      title: t.title,
      detail: turn.status,
      since: turn.startedAt ?? turn.createdAt,
      refs: { turnId: turn.id },
    });
  } else if (!needsYou && !turn && isChecking(review)) {
    // The run ended and its checks are running (activity `checking`).
    out.push({
      ...base,
      id: `running:${t.id}`,
      bucket: 4,
      kind: "running",
      title: t.title,
      detail: "checking",
      since: review.receipt?.createdAt ?? t.createdAt,
      refs: review.receipt ? { receiptId: review.receipt.id } : {},
    });
  } else if (!needsYou && !turn && fu.agentsSince !== null) {
    // Its run ended, but sub-agents work on for it, and their results wake it.
    out.push({
      ...base,
      id: `running:${t.id}`,
      bucket: 4,
      kind: "running",
      title: t.title,
      detail: "waitingChildren",
      since: fu.agentsSince,
      refs: {},
    });
  } else if (!needsYou && !turn && attention.finished) {
    out.push(finishedEntry(attention.finished, t.title, base));
  }
  out.push(...reviewEntries(t, turn, review, base));
  withWaiting(out, fu, t, base);
  return out;
}

type Base = Omit<DeskEntry, "id" | "bucket" | "kind" | "title" | "detail" | "since" | "refs">;

/** Work that ended and that the user hasn't seen: bucket 2 when it went wrong, else 3. */
function finishedEntry(work: FinishedWork, title: string, base: Base): DeskEntry {
  const well = work.outcome === "completed" || work.outcome === "checksPassed";
  return {
    ...base,
    id: finishedId(work),
    bucket: well ? 3 : 2,
    kind: "finished",
    title,
    detail: work.detail,
    since: work.at,
    refs: work.receiptId ? { receiptId: work.receiptId } : {},
    outcome: work.outcome,
  };
}

/**
 * Bucket 2 (the latest Receipt has a failed, errored or timed-out check) or else bucket 3 (it's
 * unreviewed and nothing runs any more): only while the attempt is unreviewed and idle.
 */
function reviewEntries(t: Thread, turn: Turn | null, review: ReviewView, base: Base): DeskEntry[] {
  const r = review.receipt;
  if (!r || r.id !== t.latestReceiptId || t.review !== "unreviewed" || turn) return [];
  const failed = failedChecks(review.checks) > 0;
  if (!failed && isChecking(review)) return [];
  return [
    {
      ...base,
      id: `review:${t.id}`,
      bucket: failed ? 2 : 3,
      kind: failed ? "checksFailed" : "readyToReview",
      title: t.title,
      detail: reviewDetail(r, review.checks),
      since: r.createdAt,
      refs: { receiptId: r.id },
    },
  ];
}

/** Desk entries ordered as the snapshot sends them: bucket, then `since` ascending. */
export function sortDesk(entries: DeskEntry[]): DeskEntry[] {
  return entries.sort((a, b) => a.bucket - b.bucket || a.since.localeCompare(b.since));
}
