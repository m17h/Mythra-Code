// The agents record (screens.md, running thread 4): one record per turn that started sub-agents.
// Folded: "Started 12 agents · 3 working · 1 waiting · …" and the trust line, who answered their
// requests (never the user, decisions/0006). Unfolded: a row per agent that opens its thread. A basic
// version; M3.12 finishes it (provider logos, the Agents panel, steering).
import { useSelector } from "../data/hooks.ts";
import { useOpen, useTimelineEnv } from "./context.ts";
import { Icon, type IconName, Spinner } from "./icons.tsx";
import { useElapsed } from "./RunRow.tsx";
import type { Child } from "./rows.ts";
import styles from "./timeline.module.css";

type State = "working" | "waiting" | "queued" | "done" | "stopped" | "failed";

const STATE: Record<string, State> = {
  starting: "working",
  running: "working",
  waitingChildren: "working",
  blocked: "waiting",
  queued: "queued",
  awaitingLaunchApproval: "queued",
  completed: "done",
  cancelled: "stopped",
  interrupted: "stopped",
  launchDenied: "stopped",
  failed: "failed",
};

const ORDER: State[] = ["working", "waiting", "queued", "done", "stopped", "failed"];
const GLYPH: Record<State, IconName | null> = {
  working: null,
  waiting: "clock",
  queued: "clock",
  done: "check",
  stopped: "stop",
  failed: "xCircle",
};

const stateOf = (c: Child): State => STATE[c.status] ?? "working";

function useTrustLine(threadId: string, childThreadIds: ReadonlySet<string>): string {
  const tally = useSelector((s) => {
    let allowed = 0;
    let denied = 0;
    for (const r of s.entities.request.values()) {
      if (r.routedTo?.parentThreadId !== threadId || !childThreadIds.has(r.threadId)) continue;
      const a = r.claim?.answer;
      if (!a) continue;
      const option = a.kind === "approval" ? r.options.find((o) => o.id === a.optionId) : undefined;
      if (option?.kind === "deny" || ("approve" in a && a.approve === false)) denied++;
      else allowed++;
    }
    return `${allowed}:${denied}`;
  });
  const [allowed = 0, denied = 0] = tally.split(":").map(Number);
  const total = allowed + denied;
  if (!total) return "Their requests go to this thread's agent, not to you";
  const parts = [allowed && `${allowed} allowed`, denied && `${denied} denied`].filter(Boolean);
  return `This thread's agent answered ${total} ${total === 1 ? "request" : "requests"} from them: ${parts.join(", ")}`;
}

export function AgentsRecord({ rowKey, agents }: { rowKey: string; agents: readonly Child[] }) {
  const env = useTimelineEnv();
  const [open, toggle] = useOpen(rowKey);
  const counts = new Map<State, number>();
  for (const c of agents) counts.set(stateOf(c), (counts.get(stateOf(c)) ?? 0) + 1);
  const summary = ORDER.flatMap((s) => (counts.get(s) ? [`${counts.get(s)} ${s}`] : [])).join(
    " · ",
  );
  const trust = useTrustLine(env.threadId, new Set(agents.map((c) => c.childThreadId)));
  return (
    <div className={styles.dlg}>
      <button type="button" className={styles.dlgHead} aria-expanded={open} onClick={toggle}>
        <Icon name="chevron" size={12} className={styles.chev} />
        <span className={styles.dlgL1}>
          <span className={styles.dlgStarted}>
            Started {agents.length} {agents.length === 1 ? "agent" : "agents"}
          </span>
          <span className={styles.sepDot} aria-hidden="true" />
          <span>{summary}</span>
        </span>
        <span className={styles.dlgL2}>
          <Icon name="shield" className={styles.recIcon} />
          <span>{trust}</span>
        </span>
      </button>
      {open && (
        <div className={styles.dlgRows}>
          {agents.map((c) => (
            <AgentRow key={c.id} child={c} />
          ))}
        </div>
      )}
    </div>
  );
}

function AgentRow({ child }: { child: Child }) {
  const env = useTimelineEnv();
  const state = stateOf(child);
  const running = state === "working" || state === "waiting";
  const elapsed = useElapsed(child.startedAt, running ? undefined : child.endedAt, true);
  const glyph = GLYPH[state];
  const end =
    state === "queued"
      ? "Queued"
      : state === "stopped"
        ? "Stopped"
        : state === "failed"
          ? "Failed"
          : state === "waiting"
            ? "Waiting"
            : elapsed;
  const model = child.executedModel ?? child.model;
  const billing = child.billing.source === "apiKey" ? " · API key" : "";
  return (
    <button
      type="button"
      className={styles.arow}
      disabled={!env.openThread}
      title="Open its thread"
      onClick={() => env.openThread?.(child.childThreadId)}
    >
      <span className={styles.glyph}>
        {glyph ? <Icon name={glyph} className={styles.recIcon} /> : <Spinner size={14} />}
      </span>
      <span className={styles.arowTitle}>{child.title}</span>
      <span className={styles.who}>
        {model}
        {billing}
      </span>
      <span className={styles.st}>{end}</span>
      <Icon name="chevron" className={styles.go} />
    </button>
  );
}
