// The Inbox's pure parts (product.md §2.8, screens.md › Inbox): which section an entry is in, what its
// row says, and which entry is selected after the list changes. No React here, so the rules that
// guard real bugs ("answering advances to the next entry") have table tests.
import type { EntityOf } from "@mythra/client";
import type { GlyphKind } from "../ui/StateGlyph.tsx";

export type DeskEntry = EntityOf<"deskEntry">;

/** In the order the page shows them. */
export const SECTIONS = ["needs", "finished", "working"] as const;
export type SectionKind = (typeof SECTIONS)[number];
export type Sections = Record<SectionKind, DeskEntry[]>;

/**
 * What needs the user, the one that has waited longest first; what finished and they haven't seen, the
 * newest first; and what works. The engine says all of it: an entry leaves when it takes it away. Its
 * other entries (an attempt that's ready to review, a follow-up that waits) belong to the thread's own
 * page. One that carries a parent thread is a sub-agent's, which goes to its parent agent
 * (decisions/0006), so it is dropped even if an engine sent one. A sub-agent on hold comes without
 * one: only the user can say what becomes of the message it waits with.
 */
export function inboxSections(entries: readonly DeskEntry[]): Sections {
  const own = entries.filter((e) => !e.parentThreadId);
  return {
    needs: own.filter((e) => e.bucket === 1),
    finished: own
      .filter((e) => e.kind === "finished")
      .sort((a, b) => (a.since < b.since ? 1 : a.since > b.since ? -1 : 0)),
    working: own.filter((e) => e.kind === "running"),
  };
}

/** The Inbox as the sidebar's list shows it (Settings › General): a row per thread. */
export interface ThreadRows {
  /** What needs the user, then what finished unseen. */
  waiting: DeskEntry[];
  working: DeskEntry[];
  /** Every thread in either, which has no second row in its project meanwhile. */
  threads: ReadonlySet<string>;
}

/**
 * The same sections in the same order, a thread at its first place only, however many entries it has.
 * An entry without a thread has no row to be. `inFront` is the thread the user is looking at: work that
 * ends there is seen, so it never blinks up here while the engine hears of it.
 */
export function threadRows(sections: Sections, inFront: string | null): ThreadRows {
  const threads = new Set<string>();
  const first = (entries: readonly DeskEntry[]) =>
    entries.filter(({ threadId }) => {
      if (!threadId || threads.has(threadId)) return false;
      threads.add(threadId);
      return true;
    });
  const finished = sections.finished.filter((e) => e.threadId !== inFront);
  return {
    waiting: first([...sections.needs, ...finished]),
    working: first(sections.working),
    threads,
  };
}

/** What the sidebar counts. Finished work that was seen has no entry any more. */
export const isUnseen = (e: DeskEntry): boolean =>
  e.kind === "finished" || (e.bucket === 1 && !e.seen);

/** A thread on hold, not just a queued message: the user says what becomes of it (held/held.ts). */
export const isHold = (e: DeskEntry): boolean =>
  e.kind === "deliveryUnknown" || (e.kind === "queueHeld" && e.refs.queueEntryId === undefined);

/** Why it's here, in a word or two. */
const REASON: Partial<Record<DeskEntry["kind"], string>> = {
  question: "Question",
  approval: "Approval",
  childLaunch: "Wants to start an agent",
  runControl: "Wants to use Run",
  deliveryUnknown: "Not sure it was sent",
  queueHeld: "On hold",
  checkoutQuarantined: "Folder on hold",
  spendingLimit: "Spending limit",
  providerSignedOut: "Signed out",
  childResultsHeld: "Sub-agents' results",
};

const ENDED: Partial<Record<NonNullable<DeskEntry["outcome"]>, string>> = {
  completed: "Finished",
  failed: "Failed",
  interrupted: "Interrupted",
  checksFailed: "Checks failed",
  checksPassed: "Checks passed",
};

/** A working thread's state, from the word the engine puts in `detail`. */
const WORKING: Record<string, string> = {
  queued: "Queued",
  starting: "Starting",
  stopping: "Stopping",
  checking: "Running checks",
  waitingChildren: "Its sub-agents are working",
};

export interface RowWords {
  glyph: GlyphKind;
  reason: string;
  detail: string;
}

export function rowWords(e: DeskEntry): RowWords {
  if (e.kind === "running") {
    return { glyph: "working", reason: WORKING[e.detail] ?? "Working", detail: "" };
  }
  if (e.kind === "finished") {
    const glyph = e.bucket === 2 ? "failed" : "review";
    return { glyph, reason: ENDED[e.outcome ?? "completed"] ?? "Finished", detail: e.detail };
  }
  return { glyph: "needs", reason: REASON[e.kind] ?? "Needs you", detail: e.detail };
}

/** A stop for J and K, top to bottom: the rows on screen, and Working's head, which unfolds it. */
export interface Stop {
  id: string;
  section: SectionKind;
  /** None: it's the head. */
  entry?: DeskEntry;
}

export const FOLD = "fold:working";

export function stopsOf(sections: Sections, open: boolean): Stop[] {
  return SECTIONS.flatMap((section) => {
    const rows = sections[section].map((entry): Stop => ({ id: entry.id, section, entry }));
    if (section !== "working" || rows.length === 0) return rows;
    return [{ id: FOLD, section }, ...(open ? rows : [])];
  });
}

const waiting = (stops: readonly Stop[]) =>
  stops.filter((s) => s.section !== "working").map((s) => s.id);

/** Where the page opens: on what needs the user, else on what finished; never on what works. */
export const startAt = (stops: readonly Stop[]): string | null => waiting(stops)[0] ?? null;

/**
 * The selection after the list changed (nextSelection). From what waited on the user it never goes to
 * what works: once nothing waits, nothing is selected.
 */
export function nextStop(
  before: readonly Stop[],
  selected: string | null,
  after: readonly Stop[],
): string | null {
  const all = after.map((s) => s.id);
  if (selected !== null && all.includes(selected)) return selected;
  const waited = waiting(before);
  if (selected !== null && waited.includes(selected)) {
    return nextSelection(waited, selected, waiting(after));
  }
  return nextSelection(
    before.map((s) => s.id),
    selected,
    all,
  );
}

/**
 * The selection after the list changed. The selected entry stays selected while it is there. When
 * it leaves (answered, seen), the selection moves to the entry that followed it, so answering
 * advances to the next entry; at the end of the list it moves to the one before. Never to an entry
 * the user hasn't seen move under the cursor: positions are found in the old list, not by index in
 * the new one.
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
  const next = before.slice(at + 1).find((id) => present.has(id));
  return next ?? before.slice(0, at).findLast((id) => present.has(id)) ?? after[0] ?? null;
}

/** j/k and ↓/↑: the next or previous entry, stopping at the ends. */
export function step(ids: readonly string[], selected: string | null, by: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const at = selected === null ? -1 : ids.indexOf(selected);
  if (at < 0) return by === 1 ? (ids[0] ?? null) : (ids.at(-1) ?? null);
  return ids[Math.min(ids.length - 1, Math.max(0, at + by))] ?? null;
}
