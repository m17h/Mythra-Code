// The request card (screens.md, running thread 5; Folio lineage, feedback rule 6): only ever for the
// thread's own agent. A sub-agent's requests go to its parent agent and never reach this UI
// (decisions/0006; `selectRequests` leaves them out). The answers and their safety rules live in
// data/requests.ts; this file only lays them out on the tokens.
import type { EntityOf } from "@mythra/client";
import type { RequestPrompt, ThreadId } from "@mythra/protocol";
import { useRef } from "react";
import { usePendingRequests } from "./data/hooks.ts";
import { runChanges, runPhrase, useRequest } from "./data/requests.ts";
import { QuestionFields } from "./Questions.tsx";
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
          {prompt.action === "save" && <RunChanges prompt={prompt} />}
          {prompt.command && prompt.action !== "save" && (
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

/** What an agent would put behind the Run button. Nothing here runs by approving it. */
export function RunChanges({ prompt }: { prompt: Extract<RequestPrompt, { kind: "runControl" }> }) {
  return (
    <div className={styles.files}>
      {runChanges(prompt).map((c) => (
        <span key={`${c.text}:${c.command ?? ""}`} className={styles.runChange}>
          <b>{c.text}</b>
          {c.command && <code>{c.command}</code>}
          {c.more && <span className={styles.runMore}>{c.more}</span>}
        </span>
      ))}
    </div>
  );
}

const HEADLINE: Record<string, string> = {
  command: "wants to run a command",
  fileChange: "wants to change files",
  network: "wants to reach the network",
  mcpTool: "wants to use a tool",
  outsideCheckout: "wants to work outside its checkout",
};

/** A command in its well is the whole of it: providers put it in the title too. A tool's title names it. */
const inWell = (p: RequestPrompt | undefined) =>
  p?.kind === "approval" && !!p.command && p.action !== "mcpTool";

function headline(request: EntityOf<"request">, prompt: RequestPrompt | undefined): string {
  if (prompt?.kind === "approval")
    return HEADLINE[prompt.action] ?? (inWell(prompt) ? HEADLINE.command : prompt.title) ?? "";
  if (prompt?.kind === "question")
    return prompt.questions.length > 1
      ? `has ${prompt.questions.length} questions`
      : "has a question";
  if (prompt?.kind === "runControl") return runPhrase(prompt);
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
  const { choices, prompt, send, disabled, error } = useRequest(request, live);
  const card = useRef<HTMLFieldSetElement>(null);
  const questions = prompt?.kind === "question" ? prompt.questions : null;
  const skip = () => void send({ kind: "question", answers: [] });
  const next = () => card.current?.querySelector("form")?.requestSubmit();
  useRequestKeys(card, request, choices, disabled, questions ? { allow: next, deny: skip } : null);
  const title =
    prompt?.kind === "approval" && HEADLINE[prompt.action] && !inWell(prompt) ? prompt.title : null;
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
          <QuestionFields
            requestId={request.id}
            questions={prompt.questions}
            send={send}
            skip={skip}
          />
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
