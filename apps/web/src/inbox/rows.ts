// What an Inbox row says, and what can be done with it (M4.6): from its Desk entry and its thread as
// the engine reports them. Pure, so the words and the reasons an action is off have table tests.
import type { EntityOf } from "@mythra/client";
import { attemptState } from "../attempts/data.ts";
import { threadGlyph } from "../frame/threads.ts";
import { landButton, landLine, landRunning } from "../receipt/land.ts";
import type { GlyphKind } from "../ui/StateGlyph.tsx";
import type { RowAction } from "./keys.ts";
import { type DeskEntry, primarySurface, runningWord, type Surface } from "./model.ts";
import { type BaseSection, type InboxRow, threadsOf } from "./order.ts";
import { entryPhrase } from "./phrase.ts";

type Thread = EntityOf<"thread">;

const GLYPH: Record<Exclude<BaseSection, "land" | "idle">, GlyphKind> = {
  needs: "needs",
  failed: "failed",
  review: "review",
  running: "working",
  followUps: "queued",
};

export interface RowWords {
  glyph: GlyphKind | null;
  bold: string;
  what: string;
  where: string;
  /** Set when the row is a request the user can answer here. */
  request: boolean;
}

/** The thread's Land, when it's about the commit that's kept now. */
function landOf(t: Thread | undefined) {
  const l = t?.land;
  return l && (l.source === t.keptCommit || l.commit === t.keptCommit) ? l : undefined;
}

/** What became of a thread nothing waits on, in a few words; "" when there's nothing to say. */
function idleWord(t: Thread): string {
  const l = landOf(t);
  if (l?.state === "landed")
    return l.mode === "pr" ? "pull request merged" : `landed in ${l.target}`;
  if (l?.state === "prOpen") return `pull request${l.pr?.number ? ` #${l.pr.number}` : ""} is open`;
  if (t.review === "kept") return "kept";
  if (t.review === "discarded") return "discarded";
  return t.review === "reviewed" ? "reviewed" : "";
}

/**
 * The follow-ups a thread waits on, for the row of its first entry (followups.md §7). A
 * `followUpWaiting` entry says it itself, in its detail.
 */
export function waitingLine(entry: DeskEntry): string {
  const w = entry.waitingOn ?? [];
  if (w.length === 0 || entry.kind === "followUpWaiting") return "";
  return w.length === 1 ? `Waiting on “${w[0]?.title}”` : `Waiting on ${w.length} follow-ups`;
}

interface Known {
  project: string;
  agent: string | undefined;
  request: EntityOf<"request"> | undefined;
}

export function rowWords(row: InboxRow, o: Known): RowWords {
  const { entry, thread, section, title } = row;
  const words = { bold: title, what: "", where: o.project, request: false };
  // Its attempts say where they stand, each with its own glyph.
  if (row.attempts) {
    return { ...words, glyph: null, where: `${o.project} · ${threadsOf(row).length} attempts` };
  }
  if (section === "land" || section === "idle" || !entry) {
    const l = landOf(thread);
    if (section === "land") {
      const line = l && landLine(l);
      return { ...words, glyph: line?.glyph ?? "done", what: line?.text ?? "Kept, ready to land" };
    }
    const landed = l?.state === "landed" || l?.state === "prOpen" ? landLine(l).glyph : null;
    const glyph = landed ?? (thread ? threadGlyph(thread) : null);
    return { ...words, glyph, what: thread ? idleWord(thread) : "" };
  }
  const glyph = GLYPH[section];
  const waiting = waitingLine(entry);
  const at = (where: string) => (waiting ? `${where} · ${waiting}` : where);
  const phrase = entryPhrase(entry, o.request);
  const under = `${o.project} › ${title}`;
  if (phrase !== undefined) {
    const bold = o.agent ?? "The agent";
    return { glyph, bold, what: phrase, where: at(under), request: true };
  }
  if (section === "needs") return { ...words, glyph, bold: entry.detail, where: at(under) };
  // A follow-up's detail is the engine's: "Waiting on “Fix the upload test” — when its checks pass".
  const what = section === "running" ? runningWord(entry.detail) : entry.detail;
  return { ...words, glyph, what, where: at(o.project) };
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * An attempt's row under its task: which agent, then where it stands. That's always said in words,
 * because it needn't be what the section it's in is about. `task`: the title it stands under.
 */
export function attemptWords(row: InboxRow, o: Known & { task: string }): RowWords {
  const { entry, thread, section } = row;
  const w = rowWords(row, o);
  // Its own name, when the user gave it one: the task's title is the first attempt's.
  const own = thread && thread.title !== o.task ? thread.title : "";
  const where = [own, entry ? waitingLine(entry) : ""].filter(Boolean).join(" · ");
  const words = { ...w, bold: o.agent ?? "The agent", where };
  if (w.request) return words;
  if (section === "needs" && entry) return { ...words, what: entry.detail };
  if (section === "review" && entry) return { ...words, what: `Ready to review · ${entry.detail}` };
  if (section === "idle" && thread) {
    return { ...words, what: sentence(w.what) || attemptState(thread) };
  }
  return words;
}

/**
 * Where Enter goes: the entry's own surface, a kept attempt's Receipt, else the thread. A task goes to
 * its Receipt, where its attempts stand side by side, also while none of them has one yet.
 */
export function surfaceOf(row: InboxRow): Surface {
  if (row.entry) return primarySurface(row.entry);
  if (!row.threadId) return { kind: "none" };
  const at = { projectId: row.projectId, threadId: row.threadId };
  if (row.attempts) return { kind: "receipt", ...at };
  const receiptId = row.section === "land" ? row.thread?.latestReceiptId : null;
  return receiptId ? { kind: "receipt", ...at, receiptId } : { kind: "thread", ...at };
}

const NO_THREAD = "It has no thread to open";
const WHICH = "Choose one of its attempts first";
const LOADING = "Loading its thread";
const AWAY = "Waiting for the engine";

function landOff(t: Thread | undefined, canLand: boolean, inWorktree: boolean): string | null {
  if (!t) return LOADING;
  if (t.review === "discarded") return "It was discarded";
  if (t.review !== "kept") return "Keep it first, on its Receipt";
  const button = landButton({ thread: t, supported: true, canCall: canLand, starting: false });
  if (button.phase === "running") return "It's landing now";
  if (button.phase === "blocked") return button.reason;
  if (button.phase === "hidden") {
    return t.land?.state === "landed" ? "It landed already" : "Its pull request is open already";
  }
  return inWorktree ? null : "Keep put it on your branch already";
}

function archiveOff(row: InboxRow, canArchive: boolean): string | null {
  if (row.section === "needs") return "It needs you first";
  if (row.section === "running") {
    return row.entry?.detail === "checking" ? "Its checks are running" : "Its agent is working";
  }
  if (row.section === "followUps") return "A follow-up will still wake it";
  if (!row.thread) return LOADING;
  if (landRunning(row.thread.land)) return "It's landing now";
  return canArchive ? null : AWAY;
}

/** Why an action can't be used on a row, in words, or null when it can. */
export function actionOff(
  row: InboxRow,
  action: RowAction,
  o: {
    canLand: boolean;
    canArchive: boolean;
    /** The order can be saved. */
    canOrder: boolean;
    /** The attempt works in a worktree of its own, so there's something to land. */
    inWorktree: (t: Thread) => boolean;
  },
): string | null {
  if (row.attempts && (action === "thread" || action === "land" || action === "archive")) {
    return WHICH;
  }
  switch (action) {
    case "open":
      return surfaceOf(row).kind === "none" ? NO_THREAD : null;
    case "thread":
      return row.threadId ? null : NO_THREAD;
    case "receipt":
      if (row.attempts) return null;
      if (!row.threadId) return NO_THREAD;
      return row.entry?.refs.receiptId || row.thread?.latestReceiptId ? null : "It has no Receipt";
    case "land":
      return landOff(row.thread, o.canLand, row.thread ? o.inWorktree(row.thread) : false);
    case "archive":
      return archiveOff(row, o.canArchive);
    default:
      if (!row.threadId) return "It has no thread, so it stays in the default order";
      return o.canOrder ? null : AWAY;
  }
}
