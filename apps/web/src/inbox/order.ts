// The Inbox's order (product.md §2.8, M4.6): what needs you first, then what failed, what's ready to
// review and to land, then what's running, waiting and idle. The user's pins stand on top and their
// moves come first in a section; everything else goes oldest first (idle: latest first). While the
// page is open, rows keep their place: only a new row is put in, where the order says. Pure, so the
// rules have table tests.
import type { EntityOf } from "@mythra/client";
import {
  attemptTitle,
  INBOX_ORDER_MAX,
  INBOX_PINS_MAX,
  type InboxSettings,
} from "@mythra/protocol";
import { type DeskEntry, inboxSections } from "./model.ts";

type Thread = EntityOf<"thread">;

/** Where the default order puts a row. */
export type BaseSection = "needs" | "failed" | "review" | "land" | "running" | "followUps" | "idle";
export type SectionKind = "pinned" | BaseSection;

export const SECTIONS: readonly SectionKind[] = [
  "pinned",
  "needs",
  "failed",
  "review",
  "land",
  "running",
  "followUps",
  "idle",
];

/** Folded until opened: nothing here waits on the user. */
export const FOLDED: ReadonlySet<SectionKind> = new Set(["running", "followUps", "idle"]);

export interface InboxRow {
  /** The Desk entry's id, `land:<thread>` / `idle:<thread>`, or `task:<task>`. */
  readonly id: string;
  /** What it is. A pinned row keeps it, for its glyph and words. */
  readonly section: BaseSection;
  readonly projectId: string;
  readonly threadId: string | undefined;
  readonly title: string;
  /** What the default order goes by: since when, or when the thread last changed. */
  readonly since: string;
  readonly entry: DeskEntry | undefined;
  readonly thread: Thread | undefined;
  /** A task with several attempts holds their rows, and has none of these itself (groups.ts). */
  readonly attempts?: readonly InboxRow[];
}

/** The threads a row is about, in its own order: several for a task's attempts. */
export const threadsOf = (r: InboxRow): string[] => [
  ...new Set((r.attempts ?? [r]).flatMap((x) => (x.threadId ? [x.threadId] : []))),
];

export type Sections = Readonly<Record<SectionKind, readonly InboxRow[]>>;

export const NO_ROWS: Sections = {
  pinned: [],
  needs: [],
  failed: [],
  review: [],
  land: [],
  running: [],
  followUps: [],
  idle: [],
};

export const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Oldest first; idle threads latest first. */
const DEFAULT: Record<BaseSection, (a: InboxRow, b: InboxRow) => number> = {
  needs: (a, b) => byText(a.since, b.since) || byText(a.id, b.id),
  failed: (a, b) => byText(a.since, b.since) || byText(a.id, b.id),
  review: (a, b) => byText(a.since, b.since) || byText(a.id, b.id),
  land: (a, b) => byText(a.since, b.since) || byText(a.id, b.id),
  running: (a, b) => byText(a.since, b.since) || byText(a.id, b.id),
  followUps: (a, b) => byText(a.since, b.since) || byText(a.id, b.id),
  idle: (a, b) => byText(b.since, a.since) || byText(a.id, b.id),
};

/**
 * Every row in its default section, unordered. The Desk's entries come from the engine; ready to
 * land and idle come from the open threads, for those the Desk has nothing to say about. Chats have
 * no Receipt to land and aren't work to go through, so they're left out of idle.
 */
export function baseRows(
  entries: readonly DeskEntry[],
  threads: readonly Thread[],
  o: { isChat: (projectId: string) => boolean; canLand: (t: Thread) => boolean },
): Record<BaseSection, InboxRow[]> {
  const byId = new Map(threads.map((t) => [t.id as string, t]));
  const out: Record<BaseSection, InboxRow[]> = {
    needs: [],
    failed: [],
    review: [],
    land: [],
    running: [],
    followUps: [],
    idle: [],
  };
  const active = new Set<string>();
  const waiting = new Set<string>();
  const s = inboxSections(entries);
  for (const [section, list] of [
    ["needs", s.needs],
    ["failed", s.failed],
    ["review", s.review],
    ["running", s.running],
    ["followUps", s.followUps],
  ] as const) {
    for (const e of list) {
      const threadId = e.threadId as string | undefined;
      if (threadId) (section === "followUps" ? waiting : active).add(threadId);
      out[section].push({
        id: e.id,
        section,
        projectId: e.projectId,
        threadId,
        title: e.title,
        since: e.since,
        entry: e,
        thread: threadId ? byId.get(threadId) : undefined,
      });
    }
  }
  for (const t of threads) {
    if (active.has(t.id) || t.state !== "open" || t.lineage.kind === "child" || t.removedAt)
      continue;
    const row = (section: "land" | "idle"): InboxRow => ({
      id: `${section}:${t.id}`,
      section,
      projectId: t.projectId,
      threadId: t.id,
      title: attemptTitle(t),
      since: t.updatedAt,
      entry: undefined,
      thread: t,
    });
    if (o.canLand(t)) out.land.push(row("land"));
    else if (!waiting.has(t.id) && !o.isChat(t.projectId)) out.idle.push(row("idle"));
  }
  return out;
}

/**
 * The sections as the page draws them: pins on top, then each section with moved threads first. A
 * task goes by the first of its attempts that's pinned or moved.
 */
export function arrange(rows: Record<BaseSection, InboxRow[]>, prefs: InboxSettings): Sections {
  const pinned = new Map(prefs.pinned.map((id, i) => [id as string, i]));
  const moved = new Map(prefs.order.map((id, i) => [id as string, i]));
  const at = (m: ReadonlyMap<string, number>, r: InboxRow): number =>
    r.attempts
      ? Math.min(...r.attempts.map((a) => at(m, a)))
      : ((r.threadId === undefined ? undefined : m.get(r.threadId)) ?? Number.POSITIVE_INFINITY);
  const out = { ...NO_ROWS } as Record<SectionKind, InboxRow[]>;
  const onTop: InboxRow[] = [];
  for (const kind of Object.keys(DEFAULT) as BaseSection[]) {
    const sorted = [...rows[kind]].sort(
      (a, b) => at(moved, a) - at(moved, b) || DEFAULT[kind](a, b),
    );
    out[kind] = sorted.filter((r) => at(pinned, r) === Number.POSITIVE_INFINITY);
    onTop.push(...sorted.filter((r) => at(pinned, r) !== Number.POSITIVE_INFINITY));
  }
  // Array sort is stable, so one thread's rows keep their sections' order.
  out.pinned = onTop.sort((a, b) => at(pinned, a) - at(pinned, b));
  return out;
}

/**
 * What stands where a row was: a second attempt turns the first one's row into its task's, and the
 * last attempt left is a row of its own again.
 */
const heir = (was: InboxRow, next: readonly InboxRow[]) => {
  const threads = threadsOf(was);
  return next.find(
    (r) => (r.attempts || was.attempts) && threadsOf(r).some((id) => threads.includes(id)),
  );
};

/**
 * What the page shows after the rows changed: what's already there keeps its place, so nothing
 * jumps while the user looks, and a new row goes in right after the row the order puts before it.
 */
export function hold(shown: Sections, next: Sections): Sections {
  const out = { ...NO_ROWS } as Record<SectionKind, InboxRow[]>;
  for (const kind of SECTIONS) {
    const rows = new Map(next[kind].map((r) => [r.id, r]));
    const there = new Set(shown[kind].map((r) => r.id).filter((id) => rows.has(id)));
    const ids = shown[kind].flatMap((r) => {
      if (there.has(r.id)) return [r.id];
      const id = heir(r, next[kind])?.id;
      if (!id || there.has(id)) return [];
      there.add(id);
      return [id];
    });
    next[kind].forEach((r, i) => {
      if (there.has(r.id)) return;
      let place = 0;
      for (let j = i - 1; j >= 0; j--) {
        const before = ids.indexOf(next[kind][j]?.id ?? "");
        if (before >= 0) {
          place = before + 1;
          break;
        }
      }
      ids.splice(place, 0, r.id);
      there.add(r.id);
    });
    out[kind] = ids.flatMap((id) => rows.get(id) ?? []);
  }
  return out;
}

/** Where a row stands on the page. An attempt's place is its task's: they're pinned and moved as one. */
export function findRow(
  s: Sections,
  id: string,
): { kind: SectionKind; at: number; row: InboxRow } | null {
  for (const kind of SECTIONS) {
    const at = s[kind].findIndex((r) => r.id === id || r.attempts?.some((a) => a.id === id));
    const row = s[kind][at];
    if (row) return { kind, at, row };
  }
  return null;
}

/** The row one place up or down in its section, or null when it's at the end already. */
export function moveRow(s: Sections, id: string, by: 1 | -1): Sections | null {
  const found = findRow(s, id);
  if (!found) return null;
  const list = [...s[found.kind]];
  const to = found.at + by;
  const other = list[to];
  if (!other) return null;
  list[to] = found.row;
  list[found.at] = other;
  return { ...s, [found.kind]: list };
}

/**
 * The saved order after a move: the moved row's section from its top down to the row, then the
 * order there was. Rows below it keep the default order, so new ones still go in where they belong.
 * `known`: threads that still exist; the others are let go.
 */
export function afterMove(
  s: Sections,
  id: string,
  prefs: InboxSettings,
  known: ReadonlySet<string>,
): InboxSettings {
  const found = findRow(s, id);
  if (!found) return prefs;
  const threads = (rows: readonly InboxRow[]) => [...new Set(rows.flatMap(threadsOf))];
  if (found.kind === "pinned") {
    const shown = threads(s.pinned);
    const rest = prefs.pinned.filter((t) => !shown.includes(t));
    return { ...prefs, pinned: [...shown, ...rest] as InboxSettings["pinned"] };
  }
  const top = threads(s[found.kind].slice(0, found.at + 1));
  const rest = prefs.order.filter((t) => !top.includes(t) && known.has(t));
  const order = [...top, ...rest].slice(0, INBOX_ORDER_MAX);
  return { ...prefs, order: order as InboxSettings["order"] };
}

/**
 * Pins a row's threads at the end of the pins, or unpins them when one of them is pinned. Null when
 * no more pins fit.
 */
export function togglePin(prefs: InboxSettings, ...threadIds: string[]): InboxSettings | null {
  const ids = threadIds as InboxSettings["pinned"];
  if (ids.some((id) => prefs.pinned.includes(id))) {
    return { ...prefs, pinned: prefs.pinned.filter((id) => !ids.includes(id)) };
  }
  if (prefs.pinned.length + ids.length > INBOX_PINS_MAX) return null;
  return { ...prefs, pinned: [...prefs.pinned, ...ids] };
}

/** Whether a move of the user's changes what the page shows, so "Back to the default order" is offered. */
export function isMoved(rows: Record<BaseSection, InboxRow[]>, prefs: InboxSettings): boolean {
  if (prefs.order.length === 0) return false;
  const here = arrange(rows, prefs);
  const plain = arrange(rows, { ...prefs, order: [] });
  return SECTIONS.some((k) => here[k].some((r, i) => r.id !== plain[k][i]?.id));
}
