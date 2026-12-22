import type { EntityOf } from "@mythra/client";
import { type RequestAnswer, RequestPrompt } from "@mythra/protocol";
import { useState } from "react";
import { useCommand } from "./commands.ts";

type Pending = EntityOf<"request">;
export type Questions = Extract<RequestPrompt, { kind: "question" }>["questions"];
interface Choice {
  label: string;
  answer: RequestAnswer;
}

/**
 * What an answer to a permission request is called: the same on a thread's card, in the Inbox, in
 * Ctrl+K and in the record it leaves. By the kind the engine reports, never by a provider's own
 * label; `same` is how our providers word that very answer.
 */
const WORDS: Record<string, { label: string; answered: string; same: readonly string[] }> = {
  allow: { label: "Allow once", answered: "Allowed once", same: ["Allow"] },
  allowSession: {
    label: "Allow for this thread",
    answered: "Allowed for this thread",
    same: ["Allow for this session"],
  },
  deny: { label: "Deny", answered: "Denied", same: [] },
};

/** The answer's name, with the provider's own words when they say something else. */
function labelOf(kind: string, own: string): string | undefined {
  const words = WORDS[kind];
  if (!words || !own || own === words.label || words.same.includes(own)) return words?.label;
  // More than a plain no, and still a no: Codex's "Deny and stop" also ends the turn.
  if (kind === "deny" && own.startsWith(`${words.label} `)) return own;
  return `${words.label} · ${own}`;
}

/** An answered request's record: "Allowed once". Undefined for a kind this build doesn't know. */
export const answeredWords = (kind: string | undefined) => WORDS[kind ?? ""]?.answered;

// A newer engine may send an unfamiliar discriminator, action or option. Never
// infer allow/deny from a label or synthesize a provider's option id.
function requestActions(request: Pending) {
  const parsed = RequestPrompt.safeParse(request.prompt);
  const prompt = parsed.success && parsed.data.kind === request.kind ? parsed.data : undefined;
  const choices: Choice[] = [];
  if (prompt?.kind === "childLaunch" || prompt?.kind === "runControl") {
    for (const approve of [false, true]) {
      choices.push({ label: approve ? "Approve" : "Deny", answer: { kind: prompt.kind, approve } });
    }
  } else if (!prompt || prompt.kind === "approval") {
    const ids = new Set(request.options.map((o) => o.id));
    // Conflicting meanings for the same id cannot be safely distinguished.
    if (ids.size !== request.options.length) return { prompt, choices };
    for (const o of request.options) {
      // A request this build can't read can only be denied, whatever its options are called.
      const label = prompt ? labelOf(o.kind, o.label) : o.kind === "deny" && labelOf(o.kind, "");
      if (o.id && label) choices.push({ label, answer: { kind: "approval", optionId: o.id } });
    }
  }
  return { prompt, choices };
}

/**
 * "Allow once" for Ctrl+Enter (keyboard.md): only an exact allow the engine offered, never a guess.
 * A question has no allow, and a sub-agent's request goes to its parent agent (decisions/0006).
 */
export function allowOnceAnswer(request: Pending): RequestAnswer | undefined {
  if (request.state !== "open" || request.routedTo) return;
  const { prompt, choices } = requestActions(request);
  if (!prompt) return;
  if (prompt.kind === "childLaunch" || prompt.kind === "runControl")
    return { kind: prompt.kind, approve: true };
  if (prompt.kind !== "approval") return;
  const allow = request.options.filter((o) => o.kind === "allow" && o.id);
  if (allow.length !== 1) return;
  return choices.find((c) => c.answer.kind === "approval" && c.answer.optionId === allow[0]?.id)
    ?.answer;
}

// Key cards by request id and revision so the form and submission guard belong
// to exactly the version shown to the user.
export function useRequest(request: Pending, live: boolean) {
  const { prompt, choices } = requestActions(request);
  const command = useCommand("request.answer");
  const [submitted, setSubmitted] = useState(false);
  const disabled = !live || request.state !== "open" || command.disabled || submitted;
  async function answer(value: RequestAnswer) {
    if (disabled) return;
    const response = await command.run(
      { requestId: request.id, answer: value },
      { expectRev: request.rev },
    );
    if (response) setSubmitted(true);
  }
  function submitQuestions(form: FormData) {
    if (prompt?.kind !== "question") return false;
    const response = questionAnswer(prompt.questions, form);
    if (response) void answer(response);
    return !!response;
  }
  return {
    prompt,
    choices: choices.map((choice) => ({
      id: choice.answer.kind === "approval" ? choice.answer.optionId : choice.label,
      label: choice.label,
      choose: () => answer(choice.answer),
    })),
    submitQuestions,
    disabled,
    error: command.error,
  };
}

function questionAnswer(questions: Questions, form: FormData): RequestAnswer | undefined {
  const answers = [];
  for (const [i, q] of questions.entries()) {
    const values = form.getAll(`option-${i}`);
    const optionIds = q.options?.filter((o) => values.includes(o.id)).map((o) => o.id) ?? [];
    const text = q.allowText ? String(form.get(`text-${i}`) ?? "").trim() : "";
    if (!text && !optionIds.length) return;
    answers.push({ questionId: q.id, optionIds, ...(text ? { text } : {}) });
  }
  return answers.length ? { kind: "question", answers } : undefined;
}
