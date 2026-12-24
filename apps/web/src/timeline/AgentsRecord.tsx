// The agents a turn started, as one quiet line where it started them (decisions/0022, I7; screens.md ›
// Agents at work): "3 agents working · 1 waiting", then "4 agents finished". It opens the Agents panel
// on them, which has the detail. Beside it, once there is any, who answered their requests (never the
// user, decisions/0006), each count from the engine (`child.requests`), unfolding to one line each.
import { selectThread } from "@mythra/client";
import { answered, useAgentNames, useRoutedRequests, useRunBy } from "../agents/data.ts";
import {
  AGENT_GLYPH,
  agentState,
  lineLabel,
  lineState,
  type Native,
  nativeState,
  paidBy,
} from "../agents/model.ts";
import { agentName } from "../composer/binding.ts";
import { useModels } from "../composer/useModels.ts";
import { useSelector } from "../data/hooks.ts";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { useOpen, useTimelineEnv } from "./context.ts";
import { Icon } from "./icons.tsx";
import { useElapsed } from "./RunRow.tsx";
import { type Child, clockTime } from "./rows.ts";
import styles from "./timeline.module.css";

type Answers = ReturnType<typeof answered>;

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
  const label = lineLabel(agents);
  const glyph = <StateGlyph kind={AGENT_GLYPH[lineState(agents)]} label="" />;
  const turnId = agents[0]?.parentTurnId;

  // A shared page has no panel to open: there the line unfolds to the agents themselves.
  if (env.stills)
    return (
      <div className={styles.agents}>
        <button type="button" className={styles.agentsLine} aria-expanded={open}>
          {glyph}
          <span>{label}</span>
        </button>
        <div className={styles.agentsFold} data-share="fold">
          {agents.map((c) => (
            <SharedAgent key={c.id} child={c} />
          ))}
          {done.length > 0 && <AnsweredRequests agent={agent} agents={agents} done={done} />}
        </div>
      </div>
    );
  return (
    <div className={styles.agents}>
      <div className={styles.agentsHead}>
        <button
          type="button"
          className={styles.agentsLine}
          aria-label={`${label}. Show them in the Agents panel`}
          data-record-agents={[...ids].join(" ")}
          onClick={() => turnId && env.showAgents?.(turnId)}
        >
          {glyph}
          <span>{label}</span>
          <Icon name="chevron" size={12} className={styles.go} />
        </button>
        {done.length > 0 && (
          <button
            type="button"
            className={styles.agentsAnswered}
            aria-expanded={open}
            onClick={toggle}
          >
            <span>{tallyOf(agent, done)}</span>
            <Icon name="chevron" size={12} className={styles.chev} />
          </button>
        )}
      </div>
      {open && done.length > 0 && (
        <div className={styles.agentsFold}>
          <AnsweredRequests agent={agent} agents={agents} done={done} />
        </div>
      )}
    </div>
  );
}

/** "Opus 5.5 answered 5 requests, 1 denied"; one nobody answered is denied by Mythra. */
function tallyOf(agent: string, done: Answers): string {
  const mine = done.filter((a) => !a.byEngine);
  const denied = mine.filter((a) => !a.allowed).length;
  const unanswered = done.length - mine.length;
  const requests = (n: number) => `${n} ${n === 1 ? "request" : "requests"}`;
  if (!mine.length) return `Mythra denied ${requests(unanswered)} nobody answered`;
  return `${agent} answered ${requests(mine.length)}${denied ? `, ${denied} denied` : ""}${
    unanswered ? `; Mythra denied ${unanswered} nobody answered` : ""
  }`;
}

function AnsweredRequests({
  agent,
  agents,
  done,
}: {
  agent: string;
  agents: readonly Child[];
  done: Answers;
}) {
  const titleOf = new Map(agents.map((c) => [c.childThreadId, c.title]));
  return (
    <>
      <div className={styles.agentsSub}>Requests {agent} answered</div>
      {done.map(({ request: r, allowed: ok, byEngine }) => (
        <div key={r.id} className={styles.agentsReq}>
          <Icon name={ok ? "check" : "x"} className={ok ? styles.positive : styles.negative} />
          <span className={styles.agentTitle} data-tip-overflow="">
            <span data-truncate="">
              {byEngine ? "Mythra denied" : ok ? "Allowed" : "Denied"} <code>{commandOf(r)}</code>{" "}
              for {titleOf.get(r.threadId) ?? "an agent"}
              {feedbackOf(r) && `: ${feedbackOf(r)}`}
            </span>
          </span>
          <span className={styles.st}>{clockTime(r.claim?.at)}</span>
        </div>
      ))}
    </>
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

/** One agent in a shared page. */
function SharedAgent({ child }: { child: Child }) {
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
  const paid = paidBy(child);
  return (
    <div className={styles.sharedAgent}>
      <StateGlyph kind={AGENT_GLYPH[state]} />
      <span className={styles.agentTitle}>{child.title}</span>
      <span className={styles.who}>{paid ? `${model} · ${paid}` : model}</span>
      <span className={styles.st}>{end}</span>
    </div>
  );
}
