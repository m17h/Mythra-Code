// One-line records in the conversation: notices, how a request was answered, how a turn ended, and
// an agent's report. Each says what the engine reported, in words, with a glyph; none of them is
// inferred from time passing.
import type { EntityOf } from "@mythra/client";
import { AnsweredNotice, AskedLine } from "../agents/AgentLines.tsx";
import { useSelector } from "../data/hooks.ts";
import { RedoButton } from "../undo/RedoButton.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { LimitOffer } from "./LimitOffer.tsx";
import { clockTime, type ItemOf, type Turn } from "./rows.ts";
import styles from "./timeline.module.css";

const NOTICE_ICON: Record<string, IconName> = {
  deliveryUnknown: "alert",
  queueHeld: "clock",
  limitWarning: "alert",
  engineRestart: "alert",
  checksDone: "check",
  childResult: "agents",
  handoffIn: "agents",
  handoffOut: "agents",
  undo: "undo",
  redo: "redo",
  accountSwitch: "agents",
};

/** An undo that may have left files half done (decisions/0010). */
const UNSETTLED: ReadonlySet<string> = new Set(["partial", "interrupted"]);

export function NoticeRow({ item }: { item: ItemOf<"notice"> }) {
  const plain = <PlainNotice item={item} />;
  // A sub-agent's request its parent agent answered: drawn from the request (agents/).
  if (item.refs?.some((r) => r.type === "request")) {
    return <AnsweredNotice item={item} fallback={plain} />;
  }
  return plain;
}

function PlainNotice({ item }: { item: ItemOf<"notice"> }) {
  const warn =
    item.notice === "deliveryUnknown" ||
    item.notice === "limitWarning" ||
    UNSETTLED.has(item.undo?.state ?? "");
  return (
    <div
      className={warn ? `${styles.rec} ${styles.recWarn}` : styles.rec}
      role={warn ? "status" : undefined}
    >
      <Icon name={NOTICE_ICON[item.notice] ?? "info"} className={styles.recIcon} />
      <span className={styles.recText}>{item.text}</span>
      <span className={styles.meta}>
        {item.notice === "undo" && <RedoButton item={item} />}
        {clockTime(item.at)}
      </span>
    </div>
  );
}

const END_REASON: Record<string, string> = {
  userStop: "You stopped it.",
  parentStop: "Its thread stopped it.",
  forcedStop: "It was stopped by force.",
  providerError: "The provider reported an error.",
  processExited: "The provider's process exited.",
  engineLost: "The engine stopped while it worked.",
  startTimeout: "It didn't start in time.",
};

/** How a turn ended, when that needs saying: interrupted, failed, cancelled, or delivery unknown. */
export function EndedRow({ turn }: { turn: Turn }) {
  if (turn.delivery === "unknown" || turn.status === "unresolved") {
    return (
      <div className={`${styles.rec} ${styles.recWarn}`} role="status">
        <Icon name="alert" className={styles.recIcon} />
        <span className={styles.recText}>
          Delivery unknown. The message may or may not have reached the agent; check before sending
          it again.
        </span>
        <span className={styles.meta}>
          {clockTime(turn.endedAt ?? turn.startedAt ?? turn.createdAt)}
        </span>
      </div>
    );
  }
  if (turn.status === "failed") {
    return (
      <div className={styles.errCard} role="status">
        <div className={styles.errHead}>
          <Icon name="xCircle" size={16} className={styles.negative} />
          <span>The turn failed</span>
          <span className={styles.meta}>{clockTime(turn.endedAt)}</span>
        </div>
        {(turn.error?.message || turn.endReason) && (
          <p className={styles.errBody}>
            {turn.error?.message ? (
              <code>{turn.error.message}</code>
            ) : (
              END_REASON[turn.endReason ?? ""]
            )}
            {turn.error?.retryAt && ` You can retry after ${clockTime(turn.error.retryAt)}.`}
          </p>
        )}
        {turn.error?.kind === "usageLimit" && <LimitOffer turn={turn} />}
      </div>
    );
  }
  const words =
    turn.status === "interrupted"
      ? `Interrupted. ${END_REASON[turn.endReason ?? ""] ?? ""}`
      : turn.status === "cancelled"
        ? "Cancelled before it started."
        : turn.status === "abandoned"
          ? "Not sent."
          : `Ended: ${turn.status}.`;
  return (
    <div className={styles.rec}>
      <Icon name="stop" size={12} className={styles.recIcon} />
      <span className={styles.recText}>{words.trim()}</span>
      <span className={styles.meta}>{clockTime(turn.endedAt)}</span>
    </div>
  );
}

function answerWords(request: EntityOf<"request">): { ok: boolean; words: string } | null {
  const answer = request.claim?.answer;
  if (!answer) return null;
  if (answer.kind === "approval") {
    const option = request.options.find((o) => o.id === answer.optionId);
    if (option?.kind === "deny") return { ok: false, words: "Denied" };
    if (option?.kind === "allowSession") return { ok: true, words: "Allowed for this session" };
    if (option?.kind === "allow") return { ok: true, words: "Allowed once" };
    return { ok: true, words: option?.label ?? "Answered" };
  }
  if (answer.kind === "question") return { ok: true, words: "Answered" };
  if ("approve" in answer)
    return { ok: answer.approve, words: answer.approve ? "Approved" : "Denied" };
  return { ok: true, words: "Answered" };
}

/**
 * A request, after the fact. The open card for the thread's own agent is the request UI below the
 * timeline (Requests.tsx); a sub-agent's request is answered by its parent agent and only ever shows
 * here, as a calm record (decisions/0006): never a card, never for the user to answer.
 */
export function RequestRecord({ item }: { item: ItemOf<"request"> }) {
  const request = useSelector((s) => s.entities.request.get(item.requestId));
  if (!request) return null;
  const prompt = request.prompt;
  const what =
    prompt.kind === "approval"
      ? (prompt.command ?? prompt.title)
      : prompt.kind === "question"
        ? (prompt.questions[0]?.text ?? "a question")
        : prompt.kind === "runControl"
          ? `${prompt.action} Run`
          : prompt.kind === "childLaunch"
            ? prompt.taskPreview
            : "a request";
  const byParent = request.routedTo?.kind === "parentAgent";
  const answered = answerWords(request);
  if (!answered) {
    if (request.state === "expired" || request.state === "undelivered") {
      return (
        <div className={styles.rec}>
          <Icon name="clock" className={styles.recIcon} />
          <span className={styles.recText}>
            Request {request.state === "expired" ? "expired" : "not delivered"}: <code>{what}</code>
          </span>
          <span className={styles.meta}>{clockTime(request.createdAt)}</span>
        </div>
      );
    }
    if (!byParent) return null; // the open card is below the timeline
    return <AskedLine request={request} />;
  }
  // The engine's notice records who answered a routed request (AnsweredNotice); don't say it twice.
  if (byParent) return null;
  return (
    <div className={styles.rec}>
      <Icon
        name={answered.ok ? "check" : "x"}
        className={answered.ok ? styles.positive : styles.negative}
      />
      <span className={styles.recText}>
        {answered.words}: <code>{what}</code>
      </span>
      <span className={styles.meta}>{clockTime(request.claim?.at)}</span>
    </div>
  );
}

export function ReportRow({ item }: { item: ItemOf<"report"> }) {
  return (
    <div className={styles.rec}>
      <Icon name="agents" className={styles.recIcon} />
      <span className={styles.recText}>{item.report.summary}</span>
      <span className={styles.meta}>{clockTime(item.at)}</span>
    </div>
  );
}
