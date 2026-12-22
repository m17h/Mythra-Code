// The request card (screens.md, running thread 5; Folio lineage, feedback rule 6): only ever for the
// thread's own agent. A sub-agent's requests go to its parent agent and never reach this UI
// (decisions/0006; `selectRequests` leaves them out). The answers and their safety rules live in
// data/requests.ts; this file only lays them out on the tokens.
import type { EntityOf } from "@mythra/client";
import type { RequestPrompt, ThreadId } from "@mythra/protocol";
import { useRef, useState } from "react";
import { usePendingRequests } from "./data/hooks.ts";
import { type Questions, useRequest } from "./data/requests.ts";
import styles from "./Requests.module.css";
import { useRequestKeys } from "./requestKeys.ts";
import { useUsage, useUsageShow } from "./usage/data.ts";
import type { Budget } from "./usage/math.ts";
import { headroomText } from "./usage/shown.ts";

const BUDGET_NAME: Record<Budget["scope"], string> = {
  daily: "Daily limit",
  monthly: "Monthly limit",
  thread: "Thread limit",
  unknown: "Spending limit",
};

/** A spending limit's room for a paid launch, read as left or used like every limit (M3.37). */
function Headroom({ budgetId, remainingUsd }: { budgetId: string; remainingUsd: number }) {
  const { budgets } = useUsage();
  const { show } = useUsageShow();
  const budget = budgets.find((b) => b.id === budgetId);
  return (
    <p className={styles.meta}>
      {BUDGET_NAME[budget?.scope ?? "unknown"]} · {headroomText(remainingUsd, budget, show)}
    </p>
  );
}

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
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        setIncomplete(!answer(new FormData(event.currentTarget)));
      }}
    >
      {questions.map((q, i) => (
        <fieldset key={q.id} className={styles.question}>
          <legend className={styles.why}>{q.text}</legend>
          {q.options?.map((o) => (
            <label key={o.id} className={styles.option}>
              <input
                type={q.multiSelect ? "checkbox" : "radio"}
                name={`option-${i}`}
                value={o.id}
              />
              <span>
                {o.label}
                {o.description && <span className={styles.optionNote}> {o.description}</span>}
              </span>
            </label>
          ))}
          {q.allowText && (
            <textarea
              className={styles.text}
              name={`text-${i}`}
              aria-label={q.text}
              rows={2}
              placeholder="Or answer in your own words"
              spellCheck
            />
          )}
        </fieldset>
      ))}
      {incomplete && (
        <p role="alert" className={styles.error}>
          Please answer each question.
        </p>
      )}
      <div className={styles.actions}>
        <button type="submit" className={`${styles.button} ${styles.key}`}>
          Submit answers
        </button>
      </div>
    </form>
  );
}

function Details({ prompt }: { prompt: Exclude<RequestPrompt, { kind: "question" }> }) {
  switch (prompt.kind) {
    case "approval":
      return (
        <>
          {prompt.detail && <p className={styles.why}>{prompt.detail}</p>}
          {prompt.command && (
            <div className={styles.cmd}>
              <span className={styles.prompt} aria-hidden="true">
                $
              </span>
              <code>{prompt.command}</code>
              {prompt.cwd && <span className={styles.cwd}>in {prompt.cwd}</span>}
            </div>
          )}
          {!prompt.command && prompt.cwd && <p className={styles.why}>In {prompt.cwd}</p>}
          {!!prompt.paths?.length && (
            <div className={styles.files}>
              {prompt.paths.map((path) => (
                <code key={path}>{path}</code>
              ))}
            </div>
          )}
        </>
      );
    case "runControl":
      return (
        <>
          <p className={styles.why}>Run · {prompt.action}</p>
          {prompt.command && (
            <div className={styles.cmd}>
              <span className={styles.prompt} aria-hidden="true">
                $
              </span>
              <code>{prompt.command}</code>
            </div>
          )}
        </>
      );
    case "childLaunch":
      return (
        <>
          <p className={styles.why}>
            Launch child · {prompt.provider} · {prompt.model} {prompt.effort}
          </p>
          <p className={styles.why}>{prompt.taskPreview}</p>
          <p className={styles.meta}>
            {prompt.access} · {prompt.isolation} · {prompt.checkoutPath}
          </p>
          <p className={styles.meta}>
            {prompt.billingLabel} · {prompt.billing} {prompt.priceHint}
          </p>
          {prompt.budgetHeadroom?.map((b) => (
            <Headroom key={b.budgetId} budgetId={b.budgetId} remainingUsd={b.remainingUsd} />
          ))}
        </>
      );
  }
}

const HEADLINE: Record<string, string> = {
  command: "wants to run a command",
  fileChange: "wants to change files",
  network: "wants to reach the network",
  mcpTool: "wants to use a tool",
  outsideCheckout: "wants to work outside its checkout",
};

function headline(request: EntityOf<"request">, prompt: RequestPrompt | undefined): string {
  if (prompt?.kind === "approval") return HEADLINE[prompt.action] ?? prompt.title;
  if (prompt?.kind === "question") return "has a question";
  if (prompt?.kind === "runControl") return `wants to ${prompt.action} Run`;
  if (prompt?.kind === "childLaunch") return "wants to start an agent";
  return `sent a ${request.kind} request`;
}

/** The look of an answer: the first allow is the key (ink) button, Deny is ghost. Labels come from
 * data/requests.ts, which derives them from the option kinds; this only picks a style. */
function variant(label: string, all: readonly { label: string }[]): "key" | "ghost" | "plain" {
  if (/^Deny/.test(label)) return "ghost";
  const first = all.find((c) => /^(Allow|Approve)/.test(c.label));
  return first?.label === label ? "key" : "plain";
}

function RequestCard({ request, live }: { request: EntityOf<"request">; live: boolean }) {
  const { choices, prompt, submitQuestions, disabled, error } = useRequest(request, live);
  const card = useRef<HTMLFieldSetElement>(null);
  useRequestKeys(card, request, choices, disabled);
  const title = prompt?.kind === "approval" && HEADLINE[prompt.action] ? prompt.title : null;
  return (
    <fieldset ref={card} disabled={disabled} className={styles.card}>
      <legend className={styles.head}>
        <span className={styles.dot} aria-hidden="true" />
        <span>
          <b>The agent</b> {headline(request, prompt)}
        </span>
      </legend>
      <div className={styles.body}>
        {title && <p className={styles.title}>{title}</p>}
        {prompt?.kind === "question" ? (
          <QuestionFields questions={prompt.questions} answer={submitQuestions} />
        ) : (
          <>
            {prompt ? (
              <Details prompt={prompt} />
            ) : (
              <p role="alert" className={styles.error}>
                Unsupported request. This client cannot approve it.
              </p>
            )}
            <div className={styles.actions}>
              {choices.map((choice) => (
                <button
                  key={choice.id}
                  type="button"
                  className={`${styles.button} ${styles[variant(choice.label, choices)] ?? ""}`}
                  onClick={choice.choose}
                >
                  {choice.label}
                </button>
              ))}
              {!choices.length && (
                <p className={styles.meta}>No safe response is available. Update this client.</p>
              )}
            </div>
          </>
        )}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </div>
    </fieldset>
  );
}

export function Requests({ threadId }: { threadId: ThreadId }) {
  const { requests, status } = usePendingRequests(threadId);
  if (!requests.length) return null;
  return (
    <section aria-label="Pending requests" className={styles.requests} data-composer-cards="">
      {requests.map((r) => (
        // The slot is one request's, whatever its revision: what moves (frame/composerGlide.ts).
        <div key={r.id} className={styles.slot} data-composer-card="">
          <RequestCard key={r.rev} request={r} live={status?.phase === "live"} />
        </div>
      ))}
    </section>
  );
}
