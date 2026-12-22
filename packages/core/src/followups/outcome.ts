// What a follow-up reports (followups.md §5): the watched thread's state when it fired, the agent's
// view of a follow-up, and the wake text that delivers fired follow-ups to the launching thread.
import { Buffer } from "node:buffer";
import type { FollowUpOutcome, Item, Thread, Turn } from "@mythra/protocol";
import { type FollowUpView, followUpWhenToMcp } from "@mythra/protocol/mcp";
import { cutBytes, renderReport } from "../delegation/results.ts";
import { parseDoc, parseDocs } from "../engine/rows.ts";
import type { Store } from "../store/store.ts";
import type { FollowUpRecord } from "./records.ts";

const SUMMARY_MAX = 16 * 1024;
const WAKE_BUDGET = 16_000;

/** The watched thread right now: its state, its last run and that run's result. */
export async function outcomeOf(store: Store, threadId: string): Promise<FollowUpOutcome> {
  const thread = parseDoc<Thread>(
    await store.get("SELECT doc FROM threads WHERE id = ?", [threadId]),
  );
  const turn = parseDoc<Turn>(
    await store.get("SELECT doc FROM turns WHERE thread_id = ? ORDER BY seq DESC LIMIT 1", [
      threadId,
    ]),
  );
  const base = {
    threadState: thread?.state ?? "archived",
    activity: thread?.activity ?? "idle",
    lastTurnStatus: turn?.status ?? null,
  } as const;
  if (!turn) {
    return { ...base, summary: "The thread hasn't run yet.", source: "none", truncated: false };
  }
  const items = parseDocs<Item>(
    await store.all(
      `SELECT doc FROM items WHERE turn_id = ? AND type IN ('report', 'assistant')
        ORDER BY seq DESC LIMIT 200`,
      [turn.id],
    ),
  );
  const report = items.find((i) => i.type === "report");
  if (report?.type === "report") {
    const cut = cutBytes(renderReport(report.report), SUMMARY_MAX);
    return { ...base, summary: cut.text, source: "report", truncated: cut.truncated };
  }
  const last = items.find((i) => i.type === "assistant" && i.text.trim() !== "");
  const lastText = last?.type === "assistant" ? last.text : "";
  if (turn.status === "completed" && lastText) {
    const cut = cutBytes(lastText, SUMMARY_MAX);
    return { ...base, summary: cut.text, source: "lastMessage", truncated: cut.truncated };
  }
  if (turn.status === "completed" || !isEnded(turn.status)) {
    const what = isEnded(turn.status) ? "ended without a message" : `is ${turn.status}`;
    return { ...base, summary: `Its last run ${what}.`, source: "none", truncated: false };
  }
  const why = turn.error?.message ?? `Its last run ended ${turn.status}.`;
  const cut = cutBytes(
    lastText ? `${why}\n\nLast message before that:\n${lastText}` : why,
    SUMMARY_MAX,
  );
  return { ...base, summary: cut.text, source: "failure", truncated: cut.truncated };
}

function isEnded(s: Turn["status"]): boolean {
  return ["completed", "failed", "interrupted", "cancelled", "abandoned"].includes(s);
}

function statusLine(o: FollowUpOutcome): string {
  const where = o.threadState === "open" ? o.activity : o.threadState;
  return o.lastTurnStatus ? `${where}; its last run ${o.lastTurnStatus}` : where;
}

const NEXT = {
  finished:
    "Mythra wakes this thread when that thread finishes. Don't poll; end your turn when you're done.",
  afterDelay: "Mythra wakes this thread at dueAt. Don't poll; end your turn when you're done.",
  checksPassed:
    "Mythra wakes this thread once that thread has finished and its checks all passed; if they fail, it keeps waiting for a later pass. Don't poll; end your turn when you're done.",
  fired:
    "It fired. The result reaches this thread as a message (held for the user after a restart).",
  done: "Delivered. Set another with mythra_followup_create if you need one.",
  cancelled: "Cancelled; it won't fire.",
} as const;

export function followUpView(f: FollowUpRecord, threadTitle: string): FollowUpView {
  const o = f.outcome;
  return {
    followUpId: f.id,
    threadId: f.threadId,
    link: `mythra://thread/${f.threadId}`,
    threadTitle,
    when: followUpWhenToMcp(f.when),
    dueAt: f.dueAt ?? null,
    note: f.note ?? null,
    status: f.status,
    firedAt: f.firedAt ?? null,
    outcome: o
      ? {
          threadStatus: o.threadState === "open" ? o.activity : o.threadState,
          lastRunStatus: o.lastTurnStatus,
          summary: o.summary,
          source: o.source === "lastMessage" ? "last_message" : o.source,
          truncated: o.truncated,
        }
      : null,
    next: f.status === "waiting" ? NEXT[f.when] : NEXT[f.status],
  };
}

/** §5: fired follow-ups inline, oldest first, while they fit in 16,000 bytes; the rest point. */
export function followUpWakeText(
  followUps: readonly FollowUpRecord[],
  label: (f: FollowUpRecord) => string,
): string {
  const parts: string[] = [];
  let used = 0;
  const sorted = [...followUps].sort((a, b) => (a.firedAt ?? "").localeCompare(b.firedAt ?? ""));
  for (const f of sorted) {
    const o = f.outcome;
    const when = followUpWhenToMcp(f.when) + (f.dueAt ? `, due ${f.dueAt}` : "");
    const head = `Follow-up ${f.id} [${when}] on thread ${f.threadId} (${label(f)})`;
    const late = f.firedLate
      ? "It fired while Mythra was restarting, so the user released it to you.\n"
      : "";
    const note = f.note ? `Your note: ${f.note}\n` : "";
    const status = o ? `Thread status: ${statusLine(o)}.\n` : "";
    const result = o && o.source !== "none" ? `Result (${o.source}):\n${o.summary}\n` : "";
    const full = `${head}:\n${late}${note}${status}${result}`;
    const size = Buffer.byteLength(full, "utf8");
    if (used + size <= WAKE_BUDGET && !o?.truncated) {
      parts.push(full);
      used += size;
    } else {
      const pointer = `${head}: ${note}${status}Result too long to inline. Call mythra_thread_read {"threadId":"${f.threadId}"}.\n`;
      parts.push(pointer);
      used += Buffer.byteLength(pointer, "utf8");
    }
  }
  return `<mythra_follow_ups>\n${parts.join("\n")}</mythra_follow_ups>\nReview each now and act: read more with mythra_thread_read, message the thread with mythra_thread_send, or set another follow-up with mythra_followup_create.`;
}
