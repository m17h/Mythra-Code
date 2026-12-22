// A task's attempts stand together on the Inbox (product.md §2.8): under the task's own row, which
// opens its Receipt with the attempts side by side, one row for each thing an attempt has to say.
// Pure, like the order they go into (order.ts), which moves and pins them as one.
import { type BaseSection, byText, type InboxRow, SECTIONS, type SectionKind } from "./order.ts";

/** What waits on the user first. */
const URGENCY = SECTIONS.filter((k): k is BaseSection => k !== "pinned");

/**
 * The rows with each task's attempts under one of the task's own. A task stands in the section of its
 * most urgent attempt, since when that one is there. A thread that is its task's only one here stays a
 * row of its own, and so does a sub-agent's: its work is its parent's, not another attempt.
 */
export function groupAttempts(
  rows: Readonly<Record<BaseSection, readonly InboxRow[]>>,
): Record<BaseSection, InboxRow[]> {
  const tasks = new Map<string, InboxRow[]>();
  for (const r of URGENCY.flatMap((k) => rows[k])) {
    if (!r.thread || r.thread.lineage.kind === "child") continue;
    const task = tasks.get(r.thread.taskId);
    if (task) task.push(r);
    else tasks.set(r.thread.taskId, [r]);
  }
  const under = new Set<InboxRow>();
  const blocks: InboxRow[] = [];
  for (const [id, all] of tasks) {
    if (all.every((r) => r.threadId === all[0]?.threadId)) continue;
    for (const r of all) under.add(r);
    blocks.push(blockOf(id, all));
  }
  const out = {} as Record<BaseSection, InboxRow[]>;
  for (const k of URGENCY) {
    out[k] = [...rows[k].filter((r) => !under.has(r)), ...blocks.filter((b) => b.section === k)];
  }
  return out;
}

/** `all`: the task's rows, the most urgent first. */
function blockOf(taskId: string, all: readonly InboxRow[]): InboxRow {
  const section = all[0]?.section ?? "idle";
  const since = all.flatMap((r) => (r.section === section ? [r.since] : [])).sort();
  // A, B, … in the order they were started, as on the Receipt.
  const started = (r: InboxRow) => r.thread?.createdAt ?? "";
  const attempts = [...all].sort((a, b) => byText(started(a), started(b)));
  // The Receipt opens on the most urgent attempt that has one; the others stand beside it.
  const open = all.find((r) => r.entry?.refs.receiptId ?? r.thread?.latestReceiptId) ?? all[0];
  return {
    id: `task:${taskId}`,
    section,
    projectId: open?.projectId ?? "",
    threadId: open?.threadId,
    title: attempts[0]?.thread?.title ?? "",
    since: (section === "idle" ? since.at(-1) : since[0]) ?? "",
    entry: undefined,
    thread: open?.thread,
    attempts,
  };
}

/**
 * The number beside a section's title: how much of what the title says is in it. Two attempts that
 * both ask something are two, as in the sidebar; what else stands under their task isn't counted.
 */
export function countOf(kind: SectionKind, rows: readonly InboxRow[]): number {
  if (kind === "pinned") return rows.length;
  return rows.flatMap((r) => r.attempts ?? [r]).filter((r) => r.section === kind).length;
}
