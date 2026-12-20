// The Agents panel's contents (screens.md › The Agents panel; feedback rule 21): every sub-agent at
// work, grouped by the thread that started it, for watching and jumping. It never shows a request
// and never uses the accent: sub-agents ask their thread's agent, never you (rule 17, 0006).
import type { EntityOf } from "@mythra/client";
import { useNavigate, useParams } from "@tanstack/react-router";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { agentName } from "../composer/binding.ts";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useModels } from "../composer/useModels.ts";
import { useProjects, useSelector } from "../data/hooks.ts";
import { useMinute } from "../frame/clock.ts";
import { age, initials } from "../frame/threads.ts";
import { threadPath } from "../routes/nav.ts";
import { formatDuration } from "../timeline/rows.ts";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import styles from "./Agents.module.css";
import { noteOpened } from "./back.ts";
import { useAgentNames, useAgentNow } from "./data.ts";
import {
  AGENT_GLYPH,
  type AgentGroup,
  agentState,
  type Child,
  finishedLabel,
  isActive,
} from "./model.ts";

type Provider = Pick<EntityOf<"provider">, "id">;

export function AgentsList({ groups, shown }: { groups: readonly AgentGroup[]; shown: boolean }) {
  const params = useParams({ strict: false }) as { threadId?: string; agentId?: string };
  const box = useRef<HTMLElement>(null);
  const names = useAgentNames(groups.map((g) => g.parent));

  // The list is one Tab stop: the agent on screen if it's listed, else the first row.
  useLayoutEffect(() => {
    const rows = [...(box.current?.querySelectorAll<HTMLElement>("[data-nav]") ?? [])];
    if (!rows.length || rows.some((r) => r.tabIndex === 0)) return;
    const here = rows.find((r) => r.getAttribute("aria-current") === "page");
    (here ?? rows[0])?.setAttribute("tabindex", "0");
  });

  if (!groups.length) {
    return (
      <div className={styles.empty}>
        <p>No agents are working.</p>
        <p>
          When a thread starts sub-agents, each one shows up here while it works. Click one to open
          its thread.
        </p>
      </div>
    );
  }
  return (
    <nav
      ref={box}
      className={styles.list}
      aria-label="Agents by thread"
      aria-keyshortcuts="ArrowUp ArrowDown J K Home End"
      onKeyDown={(e) => rove(box.current, e)}
    >
      {groups.map((g) => (
        <Group
          key={g.parentThreadId}
          group={g}
          parentAgent={names(g.parent)}
          here={params.threadId}
          agentId={params.agentId}
          watch={shown}
        />
      ))}
    </nav>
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
  if (!row) return;
  for (const r of rows) r.tabIndex = -1;
  row.tabIndex = 0;
  row.focus();
}

function Group({
  group,
  parentAgent,
  here,
  agentId,
  watch,
}: {
  group: AgentGroup;
  parentAgent: string;
  here: string | undefined;
  agentId: string | undefined;
  watch: boolean;
}) {
  const navigate = useNavigate();
  const { projects } = useProjects();
  const [open, setOpen] = useState(false);
  const parent = group.parent;
  const childThreads = useSelector((s) => s.entities.thread);
  const projectId = String(
    parent?.projectId ??
      childThreads.get(group.active[0]?.childThreadId ?? group.finished[0]?.childThreadId ?? "")
        ?.projectId ??
      "",
  );
  const project = projects.get(projectId as never);
  const title = parent?.title ?? "A thread";
  const inside =
    agentId !== undefined &&
    [...group.active, ...group.finished].some((c) => c.childThreadId === agentId);
  const current = here === group.parentThreadId && !agentId;
  const openAgent = (c: Child) => {
    noteOpened(c.childThreadId, "panel");
    void navigate({
      to: "/projects/$projectId/threads/$threadId/agents/$agentId",
      params: { projectId, threadId: group.parentThreadId, agentId: c.childThreadId },
    });
  };
  const label = finishedLabel(group.finished);
  return (
    <section className={styles.group} aria-label={`Agents for ${title}`}>
      <button
        type="button"
        data-nav=""
        tabIndex={-1}
        className={styles.head}
        aria-current={current ? "page" : undefined}
        data-inside={inside ? "" : undefined}
        data-tip="Open the thread"
        disabled={!projectId}
        onClick={() => void navigate(threadPath(projectId, group.parentThreadId))}
      >
        <span className={styles.tile} aria-hidden="true">
          {initials(project?.name ?? "")}
        </span>
        <span className={styles.ell}>{title}</span>
      </button>
      {group.active.map((c) => (
        <AgentRow
          key={c.id}
          child={c}
          parentAgent={parentAgent}
          current={c.childThreadId === agentId}
          watch={watch}
          onOpen={() => openAgent(c)}
        />
      ))}
      {group.finished.length > 0 && (
        <button
          type="button"
          data-nav=""
          tabIndex={-1}
          className={styles.fin}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <span className={styles.chev}>
            <Icon name="chevron-right" size={12} />
          </span>
          <span>{label}</span>
        </button>
      )}
      {open &&
        group.finished.map((c) => (
          <DoneRow
            key={c.id}
            child={c}
            current={c.childThreadId === agentId}
            onOpen={() => openAgent(c)}
          />
        ))}
    </section>
  );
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
  return (
    <button
      type="button"
      data-nav=""
      data-agent-row={child.childThreadId}
      tabIndex={-1}
      className={styles.row}
      aria-current={current ? "page" : undefined}
      aria-label={`${child.title}: ${doing}, ${model}`}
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
        <span className={styles.model}>{model}</span>
        <span className={styles.dot} aria-hidden="true" />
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
