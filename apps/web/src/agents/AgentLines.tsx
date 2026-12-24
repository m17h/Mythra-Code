// A sub-agent's own timeline (screens.md › A sub-agent's thread, with Back): "Opus started this
// agent for <thread>", its brief as a bubble labelled with the agent that asked, and what that agent
// allowed or denied for it, as quiet one-line records where it happened. Never a request card: a
// sub-agent's requests are its parent agent's to answer (rule 17, decisions/0006).
import { type EntityOf, selectThread, selectThreadItems } from "@mythra/client";
import { useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useSelector } from "../data/hooks.ts";
import { Icon } from "../timeline/icons.tsx";
import { clockTime } from "../timeline/rows.ts";
import tl from "../timeline/timeline.module.css";
import styles from "./AgentLines.module.css";
import { goBack } from "./back.ts";
import { answered, useAgentNames, useRoutedRequests } from "./data.ts";

type Item = EntityOf<"item">;
type UserItem = Extract<Item, { type: "user" | "unknown" }>;
type NoticeItem = Extract<Item, { type: "notice" | "unknown" }>;
type Request = EntityOf<"request">;
type Thread = EntityOf<"thread">;
type Provider = Pick<EntityOf<"provider">, "id">;

/** The thread that started a sub-agent's thread, and the name of its agent. */
function useParentOf(threadId: string): { parent: Thread | undefined; agent: string } {
  const thread = useSelector((s) => selectThread(s, threadId));
  const parentId = thread?.lineage.kind === "child" ? thread.lineage.parentThreadId : "";
  const parent = useSelector((s) => (parentId ? selectThread(s, parentId) : undefined));
  const names = useAgentNames([parent]);
  return { parent, agent: names(parent) };
}

/** The first message a sub-agent got is its brief: who sent it, and the line that says so. */
export function AgentBrief({ item }: { item: UserItem }) {
  const router = useRouter();
  const { parent, agent } = useParentOf(item.threadId);
  const first = useSelector((s) => {
    for (const i of selectThreadItems(s, item.threadId).items) {
      if (i.type === "user" && i.origin === "delegated") return i.id;
    }
    return undefined;
  });
  const text = "text" in item ? item.text : "";
  return (
    <>
      {first === item.id && (
        <div className={tl.rec}>
          <Icon name="agents" className={tl.recIcon} />
          <span className={tl.recText}>
            {agent} started this agent for{" "}
            <button type="button" className={styles.link} onClick={() => goBack(router.history)}>
              {parent?.title ?? "its thread"}
            </button>
          </span>
          <span className={tl.meta}>{clockTime(item.at)}</span>
        </div>
      )}
      <div className={tl.user}>
        <div className={styles.from}>
          <ProviderLogo
            provider={parent ? ({ id: parent.binding.provider } as Provider) : undefined}
            size={12}
          />
          <span>{agent}</span>
        </div>
        <div className={tl.bubble}>{text}</div>
      </div>
    </>
  );
}

/**
 * Mythra passing on its agents' results or requests to this thread's agent. The words are for the
 * agent, not you, so a turn keeps one quiet line of it. The number is of times, not of agents: one
 * message can bring several results, and an agent can send more than one.
 */
export function UpdatesLine({ items }: { items: readonly UserItem[] }) {
  const last = items.at(-1);
  const thread = useSelector((s) => selectThread(s, last?.threadId ?? ""));
  const names = useAgentNames([thread]);
  return (
    <div className={tl.rec}>
      <Icon name="agents" className={tl.recIcon} />
      <span className={tl.recText}>
        Agent updates went to {names(thread)}
        {items.length > 1 && ` · ${items.length} times`}
      </span>
      <span className={tl.meta}>{clockTime(last?.at)}</span>
    </div>
  );
}

function what(r: Request): string {
  const p = r.prompt;
  if (p.kind === "approval") return p.command ?? p.title;
  if (p.kind === "question") return p.questions[0]?.text ?? "a question";
  return "a request";
}

function note(r: Request): string {
  const a = r.claim?.answer;
  return a && "feedback" in a && a.feedback ? a.feedback : "";
}

/** One answered request, as the sub-agent's record of it: "Opus 5.5 allowed `pnpm test`". */
function AnsweredLine({ request, agent }: { request: Request; agent: string }) {
  const [a] = answered([request]);
  if (!a) return null;
  const who = a.byEngine ? "Mythra" : agent;
  const verb = request.prompt.kind === "question" ? "answered" : a.allowed ? "allowed" : "denied";
  const why = note(request);
  return (
    <div className={tl.rec}>
      <Icon name={a.allowed ? "check" : "x"} className={a.allowed ? tl.positive : tl.negative} />
      <span className={`${tl.recText} ${styles.ell}`} data-tip-overflow="">
        <span data-truncate="">
          {who} {verb} <code>{what(request)}</code>
          {why && `: ${why}`}
        </span>
      </span>
      <span className={tl.meta}>{clockTime(request.claim?.at)}</span>
    </div>
  );
}

/**
 * The engine's note that a routed request was answered (it names the request). Drawn from the
 * request, read back with `child.requests` after it closed; its own words if that isn't there.
 */
export function AnsweredNotice({ item, fallback }: { item: NoticeItem; fallback: ReactNode }) {
  const { agent } = useParentOf(item.threadId);
  const ref = "refs" in item ? item.refs?.find((r) => r.type === "request") : undefined;
  const requests = useRoutedRequests(item.threadId, "");
  const request = requests.find((r) => r.id === ref?.id);
  if (!request?.claim) return fallback;
  return <AnsweredLine request={request} agent={agent} />;
}

/** A routed request still waiting on the parent agent: "Asked Opus 5.5 to run `pnpm test`". */
export function AskedLine({ request }: { request: Request }) {
  const { agent } = useParentOf(request.threadId);
  if (request.claim) return null; // its answer is the engine's notice, drawn by AnsweredNotice
  const p = request.prompt;
  const ask =
    p.kind === "approval" && p.command ? (
      <>
        Asked {agent} to run <code>{p.command}</code>
      </>
    ) : (
      <>
        Asked {agent}: <code>{what(request)}</code>
      </>
    );
  return (
    <div className={tl.rec}>
      <Icon name="clock" className={tl.recIcon} />
      <span className={`${tl.recText} ${styles.ell}`}>{ask}</span>
      <span className={tl.meta}>{clockTime(request.createdAt)}</span>
    </div>
  );
}
