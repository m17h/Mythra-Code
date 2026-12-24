// A settled child's result (subagents.md §4.1 step 1), the agent-facing TaskView (§2.3), and the
// wake text that delivers results into the parent (§4.4).
import { Buffer } from "node:buffer";
import type { AgentReport, Item, Turn } from "@mythra/protocol";
import {
  accessToMcp,
  billingToMcp,
  type ChildRequestView,
  childStatusToMcp,
  type TaskView,
} from "@mythra/protocol/mcp";
import { parseDocs } from "../engine/rows.ts";
import { isChildTerminal } from "../lifecycle/child-task.ts";
import type { Store } from "../store/store.ts";
import type { SlotWait } from "./slots.ts";
import type { TaskRecord } from "./tasks.ts";

/** Stored inline up to 64 KB (the column's CHECK); a tool result carries at most 16 KB. */
const STORED_MAX = 64 * 1024;
const VIEW_MAX = 16 * 1024;
const WAKE_BUDGET = 16_000;

export type TaskResult = NonNullable<TaskRecord["result"]>;

export function renderReport(r: AgentReport): string {
  const list = (title: string, xs: readonly string[]) =>
    xs.length ? `\n${title}:\n${xs.map((x) => `- ${x}`).join("\n")}` : "";
  return `${r.summary}${list("Verified", r.verified)}${list("Not verified", r.notVerified)}${list(
    "Risks",
    r.risks,
  )}${list("Follow-ups", r.followUps)}`;
}

/** Cuts `text` to at most `max` UTF-8 bytes without splitting a character. */
export function cutBytes(text: string, max: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= max) return { text, truncated: false };
  let end = max;
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) end--;
  return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
}

/** The result, in order: the child's last `mythra_report`, its last message, or the failure. */
export async function computeResult(
  store: Store,
  task: TaskRecord,
  lastTurn: Turn | null,
): Promise<TaskResult> {
  const items = parseDocs<Item>(
    await store.all(
      `SELECT doc FROM items WHERE thread_id = ? AND at >= ? AND type IN ('report', 'assistant')
        ORDER BY seq DESC LIMIT 200`,
      [task.childThreadId, task.createdAt],
    ),
  );
  const report = items.find((i) => i.type === "report");
  if (report?.type === "report") {
    const cut = cutBytes(renderReport(report.report), STORED_MAX);
    return { summary: cut.text, source: "report", report: report.report, truncated: cut.truncated };
  }
  const last = items.find((i) => i.type === "assistant" && i.text.trim() !== "");
  const lastText = last?.type === "assistant" ? last.text : "";
  const failed = lastTurn && lastTurn.status !== "completed";
  if (!failed && lastText) {
    const cut = cutBytes(lastText, STORED_MAX);
    return { summary: cut.text, source: "lastMessage", truncated: cut.truncated };
  }
  const why =
    lastTurn?.error?.message ??
    (task.status === "launchDenied"
      ? "The launch was denied."
      : `The child ended ${lastTurn?.status ?? task.status}.`);
  const text = lastText ? `${why}\n\nLast message before that:\n${lastText}` : why;
  const cut = cutBytes(text, STORED_MAX);
  return { summary: cut.text, source: "failure", truncated: cut.truncated };
}

const NEXT = {
  approval:
    "This project asks the user to approve paid launches. Completion or denial wakes this thread. End your turn if nothing else is left.",
  async:
    "Completion wakes this thread. Do not poll. Continue other work; end your turn when none is left.",
  blocked:
    "The child is waiting for your answer. Call mythra_request_answer for each entry in pending.requests before you end your turn.",
  done: "This result is now acknowledged; no wake will repeat it.",
} as const;

export interface ViewFacts {
  /** The child's live turn status, when it has one. */
  turnStatus: Turn["status"] | null;
  pendingQuestion: boolean;
  pendingApproval: boolean;
  /** The child's open requests, routed to this parent (decisions/0006). */
  requests?: ChildRequestView[];
  waitTimedOut?: boolean;
  /** Its run waits for a slot (slots.ts). */
  waitsFor?: SlotWait | null;
}

/** What an agent hears about a sub-agent that has to wait its turn. */
export const queuedText = (w: SlotWait): string => {
  const where = w.limit === "thread" ? "in this thread" : "on this computer";
  return `Queued: the user lets ${w.most} sub-agent${w.most === 1 ? "" : "s"} work at once ${where}. It starts by itself when one finishes; don't start it again.`;
};

/** The agent's view of a task. `blocked` is derived from open requests on the child. */
export function taskView(t: TaskRecord, f: ViewFacts): TaskView {
  let status = t.status;
  if (status === "running" && (f.pendingQuestion || f.pendingApproval)) status = "blocked";
  const terminal = isChildTerminal(t.status);
  const result =
    terminal && t.result
      ? (() => {
          const cut = cutBytes(t.result.summary, VIEW_MAX);
          return {
            summary: cut.text,
            source: t.result.source === "lastMessage" ? ("last_message" as const) : t.result.source,
            ...(t.result.report ? { report: t.result.report } : {}),
            truncated: cut.truncated || t.result.truncated,
            chars: t.result.summary.length,
          };
        })()
      : null;
  const next = terminal
    ? NEXT.done
    : status === "awaitingLaunchApproval"
      ? NEXT.approval
      : status === "blocked"
        ? NEXT.blocked
        : status === "queued" && f.waitsFor
          ? `${queuedText(f.waitsFor)} ${NEXT.async}`
          : NEXT.async;
  return {
    taskId: t.id,
    childThreadId: t.childThreadId,
    link: `mythra://thread/${t.childThreadId}`,
    title: t.title,
    role: t.role,
    status: childStatusToMcp(status),
    target: {
      providerId: t.provider,
      model: t.model,
      ...(t.executedModel ? { executedModel: t.executedModel } : {}),
    },
    isolation: t.isolation,
    checkoutPath: t.checkoutPath,
    baseSnapshot: t.base?.ref ?? null,
    access: accessToMcp(t.access),
    billing: { source: billingToMcp(t.billing.source), label: t.billing.label },
    pending: {
      question: f.pendingQuestion,
      approval: f.pendingApproval,
      ...(f.requests?.length ? { requests: f.requests } : {}),
    },
    ...(status === "queued" && f.waitsFor ? { waitsFor: f.waitsFor } : {}),
    result,
    waitTimedOut: f.waitTimedOut ?? false,
    next,
  };
}

/** §4.4: results inline, in completion order, while they fit in 16,000 bytes; the rest point. */
export function wakeText(
  tasks: readonly TaskRecord[],
  childLabel: (t: TaskRecord) => string,
): string {
  const parts: string[] = [];
  let used = 0;
  const sorted = [...tasks].sort((a, b) => (a.endedAt ?? "").localeCompare(b.endedAt ?? ""));
  for (const t of sorted) {
    const status = childStatusToMcp(t.status);
    const head = `Delegated task ${t.id} "${t.title}" [${status}] in child thread ${t.childThreadId} (${childLabel(t)})`;
    const body = t.result?.summary ?? "(no result)";
    const full = `${head}:\n${body}\n`;
    const size = Buffer.byteLength(full, "utf8");
    if (used + size <= WAKE_BUDGET && !t.result?.truncated) {
      parts.push(full);
      used += size;
    } else {
      const pointer = `${head}: result too long to inline. Call mythra_task_status {"taskId":"${t.id}"}.\n`;
      parts.push(pointer);
      used += Buffer.byteLength(pointer, "utf8");
    }
  }
  return `<mythra_delegated_results>\n${parts.join("\n")}</mythra_delegated_results>`;
}
