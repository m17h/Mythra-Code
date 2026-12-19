import type { EntityOf } from "@mythra/client";
import type { RequestPrompt, ThreadId } from "@mythra/protocol";
import { useState } from "react";
import { usePendingRequests } from "./data/hooks.ts";
import { type Questions, useRequest } from "./data/requests.ts";

function QuestionFields({
  questions,
  answer,
}: {
  questions: Questions;
  answer: (form: FormData) => boolean;
}) {
  const [incomplete, setIncomplete] = useState(false);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setIncomplete(!answer(new FormData(event.currentTarget)));
      }}
    >
      {questions.map((q, i) => (
        <fieldset key={q.id}>
          <legend>{q.text}</legend>
          {q.options?.map((o) => (
            <label key={o.id} className="block">
              <input
                type={q.multiSelect ? "checkbox" : "radio"}
                name={`option-${i}`}
                value={o.id}
              />{" "}
              {o.label} {o.description}
            </label>
          ))}
          {q.allowText && <textarea name={`text-${i}`} aria-label={q.text} />}
        </fieldset>
      ))}
      {incomplete && <p role="alert">Please answer each question.</p>}
      <button type="submit">Submit answers</button>
    </form>
  );
}

function Details({ prompt }: { prompt: Exclude<RequestPrompt, { kind: "question" }> }) {
  switch (prompt.kind) {
    case "approval":
      return (
        <>
          <strong>{prompt.title}</strong>
          {prompt.detail && <p>{prompt.detail}</p>}
          {prompt.command && <code className="block">{prompt.command}</code>}
          {prompt.cwd && <p>{prompt.cwd}</p>}
          {prompt.paths?.map((path) => (
            <p key={path}>{path}</p>
          ))}
        </>
      );
    case "runControl":
      return (
        <>
          <strong>Run · {prompt.action}</strong>
          <p>{prompt.command}</p>
        </>
      );
    case "childLaunch":
      return (
        <>
          <strong>
            Launch child · {prompt.provider} · {prompt.model} {prompt.effort}
          </strong>
          <p>{prompt.taskPreview}</p>
          <p>
            {prompt.access} · {prompt.isolation} · {prompt.checkoutPath}
          </p>
          <p>
            {prompt.billingLabel} · {prompt.billing} {prompt.priceHint}
          </p>
          {prompt.budgetHeadroom?.map((b) => (
            <p key={b.budgetId}>
              {b.budgetId} · USD {b.remainingUsd} left
            </p>
          ))}
        </>
      );
  }
}

function RequestCard({ request, live }: { request: EntityOf<"request">; live: boolean }) {
  const { choices, prompt, submitQuestions, disabled, error } = useRequest(request, live);
  return (
    <fieldset
      disabled={disabled}
      className="min-w-0 border rounded p-3 whitespace-pre-wrap wrap-anywhere"
    >
      <legend>
        {request.kind} · {request.state}
        {prompt?.kind === "approval" && ` · ${prompt.action}`}
      </legend>
      {prompt?.kind === "question" ? (
        <QuestionFields questions={prompt.questions} answer={submitQuestions} />
      ) : (
        <>
          {prompt ? (
            <Details prompt={prompt} />
          ) : (
            <p role="alert">Unsupported request. This client cannot approve it.</p>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            {choices.map((choice) => (
              <button key={choice.id} type="button" onClick={choice.choose}>
                {choice.label}
              </button>
            ))}
            {!choices.length && <p>No safe response is available. Update this client.</p>}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}

export function Requests({ threadId }: { threadId: ThreadId }) {
  const { requests, status } = usePendingRequests(threadId);
  if (!requests.length) return null;
  return (
    <section aria-label="Pending requests" className="max-h-[36vh] shrink-0 overflow-y-auto">
      {requests.map((r) => (
        <RequestCard key={`${r.id}:${r.rev}`} request={r} live={status?.phase === "live"} />
      ))}
    </section>
  );
}
