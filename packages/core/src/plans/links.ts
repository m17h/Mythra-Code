// Which items agents have (product.md §2.23). A task sent from a plan keeps what finds its item
// again (`Task.planItem`); which item of the plan that is now, and how far it got, is worked out
// from the plan, the task and its attempts every time. Nothing else is stored, so it can't disagree.
import { locate, type Plan } from "@mythra/plans";
import type { PlanLink, ProjectId, Task, Thread } from "@mythra/protocol";
import { parseDoc } from "../engine/rows.ts";
import type { Store } from "../store/store.ts";
import type { PlanText } from "./files.ts";

/** The attempt whose work reached the user's branch; the latest when several did. */
export function landedAttempt(threads: readonly Thread[]): Thread | null {
  const landed = threads.filter((t) => t.land?.state === "landed");
  const at = (t: Thread) => t.land?.updatedAt ?? "";
  return landed.sort((a, b) => (at(a) < at(b) ? 1 : -1))[0] ?? null;
}

/** An attempt that can still produce the item's work. */
const atWork = (t: Thread) => t.state === "open" && t.review !== "discarded" && !t.removedAt;

/** The latest first, and at most one per item: one being worked on or landed before a done one. */
export async function planLinks(
  store: Store,
  projectId: ProjectId,
  { path, plan }: PlanText,
): Promise<PlanLink[]> {
  const rows = await store.all<{ task: string; thread: string }>(
    `SELECT k.doc AS task, h.doc AS thread FROM tasks k JOIN threads h ON h.task_id = k.id
      WHERE k.project_id = ? AND json_extract(k.doc, '$.planItem.path') = ?
      ORDER BY k.created_at DESC, k.id DESC, h.updated_at DESC, h.id DESC`,
    [projectId, path],
  );
  const tasks = new Map<string, { task: Task; threads: Thread[] }>();
  for (const row of rows) {
    const task = parseDoc<Task>({ doc: row.task });
    const thread = parseDoc<Thread>({ doc: row.thread });
    if (!task || !thread) continue;
    const seen = tasks.get(task.id) ?? { task, threads: [] };
    seen.threads.push(thread);
    tasks.set(task.id, seen);
  }
  const links = [...tasks.values()].flatMap((t) => linkOf(plan, t.task, t.threads) ?? []);
  const taken = new Map<string, PlanLink>();
  for (const link of links) {
    if (link.item === null) continue;
    const other = taken.get(link.item);
    if (!other || (other.state === "done" && link.state !== "done")) taken.set(link.item, link);
  }
  return links.filter((l) => l.item === null || taken.get(l.item) === l);
}

function linkOf(plan: Plan, task: Task, threads: readonly Thread[]): PlanLink | null {
  const from = task.planItem;
  if (!from) return null;
  const at = locate(plan, from.item);
  // Of several that could be it, the likeliest: sending any of them again would be a guess too.
  const item = at.state === "found" ? at.item : at.state === "ambiguous" ? at.items[0] : undefined;
  const landed = landedAttempt(threads);
  const thread = landed ?? threads.find(atWork);
  if (!thread) return null;
  // Landed and then left open, or unticked again: the item can be sent once more.
  if (landed && from.settled && !item?.checked) return null;
  return {
    taskId: task.id,
    thread,
    state: item?.checked ? "done" : landed ? "landed" : "active",
    item: item?.key ?? null,
    id: from.item.id ?? null,
    text: from.item.text,
  };
}
