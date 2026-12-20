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
      if (!o.id) continue;
      let label: string;
      if (o.kind === "deny") label = "Deny";
      else if (prompt && o.kind === "allow") label = "Allow";
      else if (prompt && o.kind === "allowSession") label = "Allow for this session";
      else continue;
      if (prompt && o.label && o.label !== label) label += ` · ${o.label}`;
      choices.push({ label, answer: { kind: "approval", optionId: o.id } });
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
