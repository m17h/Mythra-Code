import type { Activity, ChatMessage, PendingApproval } from "../types";
import { loadStored, storeValue } from "./storage";

type Answers = Record<string, string[]>;
interface QuestionRecord { threadId: string; message?: ChatMessage; answers?: Answers }
const STORAGE_KEY = "kiwi.agentQuestions";
const recordKey = (threadId: string, messageId: string) => JSON.stringify([threadId, messageId]);
const records = () => loadStored<Record<string, QuestionRecord>>(STORAGE_KEY, {});

const changes = new Map<string, Set<() => void>>();
const pairedReplies = new Set<string>();

export function subscribeQuestionAnswers(threadId: string, messageId: string, listener: () => void) {
  const key = recordKey(threadId, messageId);
  const entries = changes.get(key) ?? new Set();
  entries.add(listener);
  changes.set(key, entries);
  return () => {
    entries.delete(listener);
    if (!entries.size) changes.delete(key);
  };
}

export function questionMessageId(turnId: unknown, itemId: unknown, requestId: string | number) {
  return `question-request-${JSON.stringify([turnId, itemId, requestId])}`;
}

export function pairedAnswerPending(threadId: string, messageId: string) {
  return pairedReplies.has(recordKey(threadId, messageId));
}

/** The provider may close the request before the paired computer's receipt
 * arrives. Block an overlapping local follow-up during that gap. Record only
 * an acknowledgement after delivery, never the paired computer's answers. */
export function beginPairedReply(approval: PendingApproval) {
  if (approval.method !== "item/tool/requestUserInput" || approval.params.isBlocking !== false) return;
  const { threadId, id, params } = approval;
  const messageId = questionMessageId(params.turnId, params.itemId, id);
  const key = recordKey(threadId, messageId);
  pairedReplies.add(key);
  return {
    confirm(cancelled: boolean) {
      const record = records()[key];
      const questions = record?.message?.questions;
      if (!questions?.length || record.answers) return;
      const label = cancelled ? "Dismissed on a paired computer" : "Answered on a paired computer";
      saveQuestionAnswers(threadId, messageId, Object.fromEntries(questions.map((q, index) => [q.id ?? String(index), [label]])));
    },
    release() { pairedReplies.delete(key); },
  };
}

// RPC questions are not part of the runtime's saved transcript. Keep their
// presentation and answer acknowledgements in one hydrated, removable store.
export function saveQuestionRequest(threadId: string, message: ChatMessage): void {
  const current = records();
  const key = recordKey(threadId, message.id);
  storeValue(STORAGE_KEY, { ...current, [key]: { ...current[key], threadId, message } });
}

export function savedQuestionAnswers(threadId: string, messageId: string): Answers | null {
  return records()[recordKey(threadId, messageId)]?.answers ?? null;
}

/** Check durable forms too: older unanswered questions may not be on the loaded page. */
export function hasUnansweredQuestionRequests(threadId: string): boolean {
  return Object.values(records()).some((record) => record.threadId === threadId
    && Boolean(record.message?.questions?.length) && !record.answers);
}

/** One read for the whole inbox. Question text and answers stay here. */
export function unansweredQuestionThreadIds(): Set<string> {
  const pending = new Set<string>();
  for (const record of Object.values(records())) {
    if (record.message?.questions?.length && !record.answers) pending.add(record.threadId);
  }
  return pending;
}

export function saveQuestionAnswers(threadId: string, messageId: string, answers: Answers): void {
  const current = records();
  const key = recordKey(threadId, messageId);
  storeValue(STORAGE_KEY, { ...current, [key]: { ...current[key], threadId, answers } });
  for (const notify of changes.get(key) ?? []) notify();
}

export function forgetQuestionRecords(threadId: string): void {
  const current = records();
  const retained = Object.fromEntries(Object.entries(current).filter(([, record]) => record.threadId !== threadId));
  if (Object.keys(retained).length !== Object.keys(current).length) storeValue(STORAGE_KEY, retained);
}

export function restoreQuestionRequests(threadId: string, messages: ChatMessage[], activities: Activity[], completeHistory = false): ChatMessage[] {
  const ids = new Set(messages.map((message) => message.id));
  const turnEnds = new Map<string, number>();
  let end = 0;
  for (const entry of [...messages, ...activities]) {
    end = Math.max(end, entry.timelineOrder ?? 0);
    if (entry.turnId) turnEnds.set(entry.turnId, Math.max(turnEnds.get(entry.turnId) ?? 0, entry.timelineOrder ?? 0));
  }
  const missing = Object.values(records()).flatMap((record) => record.threadId === threadId && record.message
    && !ids.has(record.message.id) && (completeHistory || (record.message.turnId && turnEnds.has(record.message.turnId))) ? [record.message] : []);
  if (!missing.length) return messages;
  return [...messages, ...missing.map((message, index) => ({ ...message,
    // Place recovered RPC forms after their own turn, before the next turn.
    timelineOrder: (turnEnds.get(message.turnId ?? "") ?? end) + (index + 1) / (missing.length + 1),
  }))].sort((left, right) => (left.timelineOrder ?? 0) - (right.timelineOrder ?? 0));
}
