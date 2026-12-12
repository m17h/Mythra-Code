import type { ChatMessage } from "../../types";
import { pairedAnswerPending, savedQuestionAnswers, saveQuestionAnswers } from "../agentQuestionRecords";

type QuestionAnswers = Record<string, string[]>;

export const deliveries = new Map<string, Promise<QuestionAnswers>>();

// The phone shares the same in-flight slot as the desktop form. A live
// response must never fall through to the ordinary steer / new-turn path.
export async function submitCompanionQuestion(
  threadId: string, message: ChatMessage, answers: QuestionAnswers, respond: () => Promise<void>,
): Promise<void> {
  const key = `kiwi.questionAnswer:${threadId}:${message.id}`;
  if (deliveries.has(key) || pairedAnswerPending(threadId, message.id) || savedQuestionAnswers(threadId, message.id) || message.questions?.some((q) => q.secret)) {
    throw new Error("This question is no longer available.");
  }
  const pending = (async () => {
    await respond();
    saveQuestionAnswers(threadId, message.id, answers);
    return answers;
  })();
  deliveries.set(key, pending);
  try { await pending; }
  finally { if (deliveries.get(key) === pending) deliveries.delete(key); }
}
