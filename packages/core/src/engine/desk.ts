// The Desk (protocol.md §5.10, lifecycle.md §11): derived from each thread's state, never stored.
// The same function feeds the `desk` snapshot and the per-step deltas, so they can't disagree.
import type {
  Checkout,
  DeskEntry,
  HostId,
  Project,
  QueueEntry,
  Request,
  Thread,
  Turn,
} from "@mythra/protocol";

export interface DeskInput {
  thread: Thread;
  project: Project;
  checkout: Checkout | null;
  activeTurn: Turn | null;
  requests: readonly Request[];
  queue: readonly QueueEntry[];
}

const RUNNING = new Set(["queued", "starting", "running", "stopping"]);

function requestDetail(r: Request): string {
  const p = r.prompt;
  if (p.kind === "approval") return p.title;
  if (p.kind === "question") return p.questions[0]?.text ?? "A question";
  if (p.kind === "childLaunch") return `Launch ${p.provider} · ${p.model}`;
  return `Run ${p.action}`;
}

export function deskEntriesFor(v: DeskInput, hostId: HostId): DeskEntry[] {
  const t = v.thread;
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
      detail: "Delivery unknown: retry, mark delivered or discard. Nothing was resent.",
      since: turn.endedAt ?? turn.startedAt ?? turn.createdAt,
      refs: { turnId: turn.id },
    });
  }
  for (const r of v.requests) {
    if (r.state !== "open") continue;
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
    out.push({
      ...base,
      id: `held:${t.id}`,
      bucket: 1,
      kind: "queueHeld",
      title: t.title,
      detail:
        hold.reason === "engineRestart"
          ? "Held after the engine restarted. Release to continue."
          : "Held until the provider is available.",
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
      detail: `A queued message is held (${head.hold.reason}).`,
      since: head.createdAt,
      refs: { queueEntryId: head.id, ...(head.hold.budgetId && { budgetId: head.hold.budgetId }) },
    });
  }
  if (turn && RUNNING.has(turn.status)) {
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
  }
  return out;
}

/** Desk entries ordered as the snapshot sends them: bucket, then `since` ascending. */
export function sortDesk(entries: DeskEntry[]): DeskEntry[] {
  return entries.sort((a, b) => a.bucket - b.bucket || a.since.localeCompare(b.since));
}
