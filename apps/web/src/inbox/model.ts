// The Inbox's pure parts (product.md §2.8, screens.md › Inbox): which section an entry is in,
// where Enter takes it, and which entry is selected after the list changes. No React here, so the
// rules that guard real bugs ("answering advances to the next entry") have table tests.
import type { EntityOf } from "@mythra/client";

export type DeskEntry = EntityOf<"deskEntry">;

export interface InboxSections {
  needs: DeskEntry[];
  failed: DeskEntry[];
  review: DeskEntry[];
  running: DeskEntry[];
  followUps: DeskEntry[];
}

/**
 * The Desk in its sections, in the engine's order (bucket, then oldest first). An entry that carries
 * a parent thread is a sub-agent's, which goes to its parent agent (decisions/0006), so it is dropped
 * even if an engine sent one. A sub-agent on hold comes without one: only the user can say what
 * becomes of the message it waits with.
 */
export function inboxSections(entries: readonly DeskEntry[]): InboxSections {
  const s: InboxSections = { needs: [], failed: [], review: [], running: [], followUps: [] };
  for (const e of entries) {
    if (e.parentThreadId) continue;
    if (e.bucket === 1) s.needs.push(e);
    else if (e.bucket === 2) s.failed.push(e);
    else if (e.bucket === 3) s.review.push(e);
    else if (e.bucket === 4) (e.kind === "followUpWaiting" ? s.followUps : s.running).push(e);
  }
  return s;
}

/** A thread on hold, not just a queued message: the user says what becomes of it (held/held.ts). */
export const isHold = (e: DeskEntry): boolean =>
  e.kind === "deliveryUnknown" || (e.kind === "queueHeld" && e.refs.queueEntryId === undefined);

export type Surface =
  | { kind: "receipt"; projectId: string; threadId: string; receiptId?: string }
  | { kind: "thread"; projectId: string; threadId: string }
  | { kind: "none" };

/**
 * Where Enter takes an entry: a failed or ready attempt opens its Receipt, everything else its
 * thread. A request is answered in place (the selected row is its card), so Enter on one opens
 * the thread for more context. Opening never answers or accepts anything.
 */
export function primarySurface(e: DeskEntry): Surface {
  if (!e.threadId) return { kind: "none" };
  const at = { projectId: e.projectId, threadId: e.threadId };
  if ((e.bucket === 2 || e.bucket === 3) && e.refs.receiptId) {
    return { kind: "receipt", ...at, receiptId: e.refs.receiptId };
  }
  return { kind: "thread", ...at };
}

/**
 * The selection after the list changed. The selected entry stays selected while it is there. When
 * it leaves (answered, kept, discarded), the selection moves to the entry that followed it, so
 * answering or acting advances to the next entry; at the end of the list it moves to the one
 * before. Never to an entry the user hasn't seen move under the cursor: positions are found in
 * the old list, not by index in the new one.
 */
export function nextSelection(
  before: readonly string[],
  selected: string | null,
  after: readonly string[],
): string | null {
  if (after.length === 0) return null;
  if (selected !== null && after.includes(selected)) return selected;
  const at = selected === null ? -1 : before.indexOf(selected);
  if (at < 0) return after[0] ?? null;
  const present = new Set(after);
  for (let i = at + 1; i < before.length; i++) {
    const id = before[i];
    if (id !== undefined && present.has(id)) return id;
  }
  for (let i = at - 1; i >= 0; i--) {
    const id = before[i];
    if (id !== undefined && present.has(id)) return id;
  }
  return after[0] ?? null;
}

/** j/k and ↓/↑: the next or previous entry, stopping at the ends. */
export function step(ids: readonly string[], selected: string | null, by: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const at = selected === null ? -1 : ids.indexOf(selected);
  if (at < 0) return by === 1 ? (ids[0] ?? null) : (ids.at(-1) ?? null);
  return ids[Math.min(ids.length - 1, Math.max(0, at + by))] ?? null;
}

/** The running entry's state word, from the turn status the engine put in `detail`. */
export function runningWord(detail: string): string {
  switch (detail) {
    case "queued":
      return "Queued";
    case "starting":
      return "Starting";
    case "stopping":
      return "Stopping";
    case "checking":
      return "Running checks";
    default:
      return "Working";
  }
}
