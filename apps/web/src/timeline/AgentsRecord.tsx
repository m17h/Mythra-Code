// The agents record (screens.md, running thread 4; round 3.1 ia.md §5): one record per turn that
// started sub-agents, folded to two lines. "Started 12 agents · 3 working · 1 waiting · …", then who
// answered their requests: "Opus 5.5 answered 5 requests from them: 4 allowed, 1 denied" (never
// the user, decisions/0006), each count from the engine (`child.requests`). Unfolded: one row per
// agent that opens its thread, then the requests its agent answered, one line each.
import { selectThread } from "@mythra/client";
import { answered, useAgentNames, useRoutedRequests, useRunBy } from "../agents/data.ts";
import { AGENT_GLYPH, agentState, type Native, nativeState, stateCounts } from "../agents/model.ts";
import { agentName } from "../composer/binding.ts";
import { useModels } from "../composer/useModels.ts";
import { useSelector } from "../data/hooks.ts";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { useOpen, useTimelineEnv } from "./context.ts";
import { Icon } from "./icons.tsx";
import { useElapsed } from "./RunRow.tsx";
import { type Child, clockTime } from "./rows.ts";
import styles from "./timeline.module.css";

/** A launch is paid when it bills an API key, or nobody can tell (subagents.md §5.4). */
const PAID: Record<string, string> = { apiKey: "API key", unknown: "billing unknown" };

export function AgentsRecord({ rowKey, agents }: { rowKey: string; agents: readonly Child[] }) {
  const env = useTimelineEnv();
  const [open, toggle] = useOpen(rowKey);
  const thread = useSelector((s) => selectThread(s, env.threadId));
  const agent = useAgentNames([thread])(thread);
  const ids = new Set(agents.map((c) => c.childThreadId));
  // A task's revision moves whenever one of its requests is answered: read the tally again then.
  const version = agents.map((c) => `${c.id}:${c.rev}`).join(",");
  const requests = useRoutedRequests(env.threadId, version).filter((r) => ids.has(r.threadId));
  const done = answered(requests);
  const mine = done.filter((a) => !a.byEngine);
  const allowed = mine.filter((a) => a.allowed).length;
  const denied = mine.length - allowed;
  const failedClosed = done.length - mine.length;
  const trust = mine.length
    ? `${agent} answered ${mine.length} ${mine.length === 1 ? "request" : "requests"} from them: ${[
        allowed && `${allowed} allowed`,
        denied && `${denied} denied`,
      ]
        .filter(Boolean)
        .join(", ")}${failedClosed ? `; Mythra denied ${failedClosed} nobody answered` : ""}`
    : failedClosed
      ? `Mythra denied ${failedClosed} ${failedClosed === 1 ? "request" : "requests"} nobody answered`
      : `Their requests go to ${agent}, never to you`;
  const titleOf = new Map(agents.map((c) => [c.childThreadId, c.title]));

  return (
    <div className={styles.dlg}>
      <button
        type="button"
        className={styles.dlgHead}
        aria-expanded={open}
        data-record-agents={[...ids].join(" ")}
        onClick={toggle}
      >
        <Icon name="chevron" size={12} className={styles.chev} />
        <span className={styles.dlgL1}>
          <span className={styles.dlgStarted}>
            Started {agents.length} {agents.length === 1 ? "agent" : "agents"}
          </span>
          <span className={styles.sepDot} aria-hidden="true" />
          <span>{stateCounts(agents)}</span>
        </span>
        <span className={styles.dlgL2}>
          <Icon name="shield" className={styles.recIcon} />
          <span>{trust}</span>
        </span>
      </button>
      {open && (
        <div className={styles.dlgRows} data-share="fold">
          {agents.map((c) => (
            <AgentRow key={c.id} child={c} />
          ))}
          {done.length > 0 && (
            <>
              <div className={styles.dlgSub}>Requests {agent} answered</div>
              {done.map(({ request: r, allowed: ok, byEngine }) => (
                <div key={r.id} className={styles.dlgReq}>
                  <Icon
                    name={ok ? "check" : "x"}
                    className={ok ? styles.positive : styles.negative}
                  />
                  <span className={styles.arowTitle} data-tip-overflow="">
                    <span data-truncate="">
                      {byEngine ? "Mythra denied" : ok ? "Allowed" : "Denied"}{" "}
                      <code>{commandOf(r)}</code> for {titleOf.get(r.threadId) ?? "an agent"}
                      {feedbackOf(r) && `: ${feedbackOf(r)}`}
                    </span>
                  </span>
                  <span className={styles.st}>{clockTime(r.claim?.at)}</span>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** A sub-agent the provider ran itself: one line that says so, with nothing to open. */
export function NativeAgent({ item }: { item: Native }) {
  const { name } = useRunBy(useTimelineEnv().threadId);
  const state = nativeState(item);
  return (
    <div className={styles.rec}>
      <StateGlyph kind={AGENT_GLYPH[state]} />
      <span className={styles.recText}>
        <span className={styles.nativeName}>{item.title}</span>, a sub-agent {name} ran itself, not
        through Mythra
      </span>
    </div>
  );
}

type Req = ReturnType<typeof useRoutedRequests>[number];

function commandOf(r: Req): string {
  const p = r.prompt;
  if (p.kind === "approval") return p.command ?? p.title;
  if (p.kind === "question") return p.questions[0]?.text ?? "a question";
  return "a request";
}

function feedbackOf(r: Req): string {
  const a = r.claim?.answer;
  return a && "feedback" in a && a.feedback ? a.feedback : "";
}

function AgentRow({ child }: { child: Child }) {
  const env = useTimelineEnv();
  const state = agentState(child);
  const running = state === "working" || state === "waiting";
  const elapsed = useElapsed(child.startedAt, running ? undefined : child.endedAt, true);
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
  const models = useModels([String(child.provider)]);
  const model = agentName(models.get(String(child.provider)), child.executedModel ?? child.model);
  // The cost source of a paid launch, where the design puts it: a notice, nothing waits on you.
  const paid = PAID[child.billing.source];
  return (
    <button
      type="button"
      className={styles.arow}
      data-arow={child.childThreadId}
      disabled={!env.openThread}
      data-tip="Open its thread"
      onClick={() => env.openThread?.(child.childThreadId)}
    >
      <StateGlyph kind={AGENT_GLYPH[state]} />
      <span className={styles.arowTitle}>{child.title}</span>
      <span className={styles.who}>
        {model}
        {paid && (
          <span data-tip={child.billing.label || paid}>
            {" · "}
            {paid}
          </span>
        )}
      </span>
      <span className={styles.st}>{end}</span>
      <Icon name="chevron" className={styles.go} />
    </button>
  );
}
