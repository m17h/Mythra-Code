// The Agents panel's contents (screens.md › The Agents panel; feedback rule 21): the sub-agents of the
// thread you're in, for watching and jumping. It never shows a request and never uses the accent:
// sub-agents ask their thread's agent, never you (rule 17, 0006).
import { type EntityOf, selectThread } from "@mythra/client";
import { useNavigate, useParams } from "@tanstack/react-router";
import { type KeyboardEvent, useLayoutEffect, useState } from "react";
import { agentName } from "../composer/binding.ts";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useModels } from "../composer/useModels.ts";
import { useSelector } from "../data/hooks.ts";
import { useAgentsGlide } from "../frame/agentsGlide.ts";
import { useMinute } from "../frame/clock.ts";
import { age } from "../frame/threads.ts";
import { formatDuration } from "../timeline/rows.ts";
import { glow } from "../ui/glow.ts";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import styles from "./Agents.module.css";
import { noteOpened } from "./back.ts";
import { useAgentNames, useAgentNow, useAgentsLoaded, useRunBy } from "./data.ts";
import type { AgentsAsk } from "./focus.ts";
import {
  AGENT_GLYPH,
  agentState,
  type Child,
  finishedLabel,
  isActive,
  type Listed,
  type Native,
  nativeState,
  paidBy,
  type ThreadAgents,
  waitsForSlot,
} from "./model.ts";

type Provider = Pick<EntityOf<"provider">, "id">;

export function AgentsList({
  threadId,
  agents: { active, finished },
  ask,
  shown,
  onOpen,
}: {
  threadId: string | undefined;
  agents: ThreadAgents;
  /** The turn whose line in the conversation was pressed. */
  ask: AgentsAsk | null;
  shown: boolean;
  /** A row was pressed, before its thread opens. */
  onOpen?: () => void;
}) {
  const navigate = useNavigate();
  const { agentId } = useParams({ strict: false }) as { agentId?: string };
  const thread = useSelector((s) => (threadId ? selectThread(s, threadId) : undefined));
  const parentAgent = useAgentNames([thread])(thread);
  const { box, ghosts } = useAgentsGlide(useAgentsLoaded(threadId) && shown);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState<AgentsAsk | null>(null);
  if (ask !== seen) {
    setSeen(ask);
    // None of those asked for is at work any more: they're in the fold.
    if (ask && !active.some((a) => a.turnId === ask.turnId)) setOpen(true);
  }

  // The list is one Tab stop: the agent on screen if it's listed, else the first row.
  useLayoutEffect(() => {
    const rows = [...(box.current?.querySelectorAll<HTMLElement>("[data-nav]") ?? [])];
    if (!rows.length || rows.some((r) => r.tabIndex === 0)) return;
    const here = rows.find((r) => r.getAttribute("aria-current") === "page");
    (here ?? rows[0])?.setAttribute("tabindex", "0");
  });

  // Asked for: focus goes to the first of them, and each glows once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per ask, not as the agents change
  useLayoutEffect(() => {
    if (!ask) return;
    const mine = [...active, ...finished].flatMap((a) => {
      if (!a.child || a.turnId !== ask.turnId) return [];
      const id = CSS.escape(a.child.childThreadId);
      return [...(box.current?.querySelectorAll<HTMLElement>(`[data-agent-row="${id}"]`) ?? [])];
    });
    if (mine[0]) focusRow(box.current, mine[0]);
    for (const row of mine) glow(row);
  }, [ask]);

  const openAgent = (c: Child) => {
    if (!thread) return;
    noteOpened(c.childThreadId, "panel");
    onOpen?.();
    void navigate({
      to: "/projects/$projectId/threads/$threadId/agents/$agentId",
      params: {
        projectId: String(thread.projectId),
        threadId: String(thread.id),
        agentId: c.childThreadId,
      },
    });
  };
  const row = (a: Listed) =>
    a.native ? (
      <NativeRow key={a.id} agent={a.native} threadId={threadId ?? ""} />
    ) : isActive(a.state) ? (
      <AgentRow
        key={a.id}
        child={a.child}
        parentAgent={parentAgent}
        current={a.child.childThreadId === agentId}
        watch={shown}
        onOpen={() => openAgent(a.child)}
      />
    ) : (
      <DoneRow
        key={a.id}
        child={a.child}
        current={a.child.childThreadId === agentId}
        onOpen={() => openAgent(a.child)}
      />
    );

  return (
    <div ref={box} className={styles.box}>
      {active.length || finished.length ? (
        <nav
          className={styles.list}
          aria-label="This thread's agents"
          aria-keyshortcuts="ArrowUp ArrowDown J K Home End"
          onKeyDown={(e) => rove(box.current, e)}
        >
          {active.map(row)}
          {finished.length > 0 && (
            <button
              type="button"
              data-nav=""
              data-glide-row="finished"
              tabIndex={-1}
              className={styles.fin}
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
            >
              <span className={styles.chev}>
                <Icon name="chevron-right" size={12} />
              </span>
              <span>{finishedLabel(finished)}</span>
            </button>
          )}
          {open && finished.map(row)}
        </nav>
      ) : (
        <div className={styles.empty} data-glide-row="empty">
          <p>{threadId ? "No agents are working." : "No thread is open."}</p>
          <p>
            {threadId
              ? "When this thread starts sub-agents, each one shows up here while it works. Click one to open its thread."
              : "Open a thread to see its sub-agents at work."}
          </p>
        </div>
      )}
      <div ref={ghosts} className={styles.ghosts} aria-hidden="true" inert />
    </div>
  );
}

/** ↑/↓ (and J/K) move between rows; Home/End jump; Enter opens (the rows are buttons). */
function rove(box: HTMLElement | null, e: KeyboardEvent) {
  if (!box || e.altKey || e.ctrlKey || e.metaKey) return;
  const rows = [...box.querySelectorAll<HTMLElement>("[data-nav]")];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const key = e.key.toLowerCase();
  let to = -1;
  if (key === "arrowdown" || key === "j") to = Math.min(rows.length - 1, at + 1);
  else if (key === "arrowup" || key === "k") to = Math.max(0, at - 1);
  else if (key === "home") to = 0;
  else if (key === "end") to = rows.length - 1;
  else return;
  e.preventDefault();
  const row = rows[to];
  if (row) focusRow(box, row);
}

function focusRow(box: HTMLElement | null, row: HTMLElement) {
  for (const r of box?.querySelectorAll<HTMLElement>("[data-nav]") ?? []) r.tabIndex = -1;
  row.tabIndex = 0;
  row.focus();
}

function AgentRow({
  child,
  parentAgent,
  current,
  watch,
  onOpen,
}: {
  child: Child;
  parentAgent: string;
  current: boolean;
  watch: boolean;
  onOpen: () => void;
}) {
  const state = agentState(child);
  const now = useMinute();
  const doing = useAgentNow(child, parentAgent, watch);
  const since = child.startedAt ?? child.createdAt;
  const models = useModels([String(child.provider)]);
  const model = agentName(models.get(String(child.provider)), child.executedModel ?? child.model);
  // The cost source of a paid launch: a notice, nothing waits on you.
  const paid = paidBy(child);
  return (
    <button
      type="button"
      data-nav=""
      data-agent-row={child.childThreadId}
      data-glide-row={child.id}
      tabIndex={-1}
      className={styles.row}
      aria-current={current ? "page" : undefined}
      aria-label={`${child.title}: ${doing}, ${model}${paid ? `, ${paid}` : ""}`}
      onClick={onOpen}
    >
      <span className={styles.l1}>
        <StateGlyph
          kind={AGENT_GLYPH[state]}
          {...(state === "waiting" ? { label: "Waiting" } : {})}
        />
        <span className={styles.ell} data-tip-overflow="">
          <span data-truncate="">{child.title}</span>
        </span>
        {state !== "queued" && <span className={styles.age}>{age(since, now)}</span>}
      </span>
      <span className={styles.l2}>
        <ProviderLogo provider={{ id: child.provider } as Provider} size={12} />
        {!waitsForSlot(child) && (
          <>
            <span className={styles.model}>{model}</span>
            <span className={styles.dot} aria-hidden="true" />
            {paid && (
              <>
                <span className={styles.paid} data-tip={child.billing.label || paid}>
                  {paid}
                </span>
                <span className={styles.dot} aria-hidden="true" />
              </>
            )}
          </>
        )}
        <span className={styles.ell} data-tip-overflow="">
          <span data-truncate="">{doing}</span>
        </span>
      </span>
    </button>
  );
}

function DoneRow({
  child,
  current,
  onOpen,
}: {
  child: Child;
  current: boolean;
  onOpen: () => void;
}) {
  const state = agentState(child);
  const took =
    child.startedAt && child.endedAt
      ? formatDuration(Date.parse(child.endedAt) - Date.parse(child.startedAt))
      : "";
  return (
    <button
      type="button"
      data-nav=""
      data-agent-row={child.childThreadId}
      data-glide-row={`${child.id}:done`}
      tabIndex={-1}
      className={styles.done}
      aria-current={current ? "page" : undefined}
      onClick={onOpen}
    >
      <StateGlyph kind={AGENT_GLYPH[state]} size={12} />
      <span className={styles.ell} data-tip-overflow="">
        <span data-truncate="">{child.title}</span>
      </span>
      <span className={styles.age}>{isActive(state) ? "" : state === "done" ? took : state}</span>
    </button>
  );
}

/** One the provider started itself: it has no thread, so there's nothing to open. */
function NativeRow({ agent, threadId }: { agent: Native; threadId: string }) {
  const state = nativeState(agent);
  const now = useMinute();
  const { provider, name } = useRunBy(threadId);
  const working = isActive(state);
  return (
    <div
      className={styles.native}
      data-glide-row={agent.id}
      data-tip={`${name} started this one itself, not through Mythra. It has no thread to open.`}
    >
      <span className={styles.l1}>
        <StateGlyph kind={AGENT_GLYPH[state]} />
        <span className={styles.ell} data-tip-overflow="">
          <span data-truncate="">{agent.title}</span>
        </span>
        <span className={styles.age}>
          {working ? age(agent.at, now) : state === "done" ? "" : state}
        </span>
      </span>
      <span className={styles.l2}>
        <ProviderLogo provider={provider} size={12} />
        <span className={styles.model}>Run by {name} itself</span>
        {agent.summary && (
          <>
            <span className={styles.dot} aria-hidden="true" />
            <span className={styles.ell} data-tip-overflow="">
              <span data-truncate="">{agent.summary}</span>
            </span>
          </>
        )}
      </span>
    </div>
  );
}
