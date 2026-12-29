// One-line records in the conversation: notices, how a request was answered, how a turn ended, and
// an agent's report. Each says what the engine reported, in words, with a glyph; none of them is
// inferred from time passing.
import type { EntityOf } from "@mythra/client";
import { AnsweredNotice, AskedLine } from "../agents/AgentLines.tsx";
import { useSelector } from "../data/hooks.ts";
import { answeredWords } from "../data/requests.ts";
import { openRunCommands } from "../drawer/runState.ts";
import { NoticeFix, needsFix } from "../git/NoticeFix.tsx";
import { Button } from "../ui/Button.tsx";
import { RedoButton } from "../undo/RedoButton.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { LimitOffer } from "./LimitOffer.tsx";
import { clockTime, type ItemOf, type Turn } from "./rows.ts";
import { SignInOffer } from "./SignInOffer.tsx";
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
  freshStart: "alert",
  snapshotFailed: "alert",
  runCommands: "pencil",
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
    item.notice === "freshStart" ||
    item.notice === "snapshotFailed" ||
    needsFix(item) ||
    UNSETTLED.has(item.undo?.state ?? "");
  const tall = item.notice === "snapshotFailed" || needsFix(item) || item.text.includes("\n");
  return (
    <div
      className={`${styles.rec} ${warn ? styles.recWarn : ""} ${tall ? styles.recTall : ""}`}
      role={warn ? "status" : undefined}
    >
      <Icon
        name={needsFix(item) ? "alert" : (NOTICE_ICON[item.notice] ?? "info")}
        className={styles.recIcon}
      />
      <span className={styles.recText}>
        {item.text}
        <NoticeFix item={item} />
      </span>
      <span className={styles.meta}>
        {item.notice === "undo" && <RedoButton item={item} />}
        {item.notice === "runCommands" && (
          <Button
            size="sm"
            variant="ghost"
            data-share="skip"
            onClick={() => openRunCommands(item.threadId)}
          >
            Edit
          </Button>
        )}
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

/** What became of a message whose delivery was never confirmed, once the user chose (T25–T27). */
function chosenWords(turn: Turn): string | null {
  if (turn.status === "abandoned")
    return "Mythra never learned whether the agent got this message.";
  return turn.endReason === "resolvedByUser" ? "You said the agent got this message." : null;
}

/** How a turn ended, when that needs saying: interrupted, failed, cancelled, or never confirmed. */
export function EndedRow({ turn }: { turn: Turn }) {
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
        {turn.error?.kind === "auth" && <SignInOffer turn={turn} />}
      </div>
    );
  }
  const words =
    chosenWords(turn) ??
    (turn.status === "interrupted"
      ? `Interrupted. ${END_REASON[turn.endReason ?? ""] ?? ""}`
      : turn.status === "cancelled"
        ? "Cancelled before it started."
        : `Ended: ${turn.status}.`);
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
    const words = answeredWords(option?.kind) ?? option?.label ?? "Answered";
    return { ok: option?.kind !== "deny", words };
  }
  if (answer.kind === "question") return { ok: true, words: "Answered" };
  if (answer.kind === "runControl" && answer.approve && answer.remember)
    return { ok: true, words: "Allowed for this thread" };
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
          ? prompt.action === "save"
            ? "change the Run button"
            : `${prompt.action} ${prompt.name ?? "Run"}`
          : prompt.kind === "childLaunch"
            ? prompt.taskPreview
            : "a request";
  const byParent = request.routedTo?.kind === "parentAgent";
  // Answered, and the agent hasn't taken it yet: its card is still there. The record comes as it goes.
  if (request.state === "claimed" && !byParent) return null;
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
  if (!byParent && prompt.kind === "question") return <AnsweredQuestions request={request} />;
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

/** What was asked and what the user said, a line each. */
function AnsweredQuestions({ request }: { request: EntityOf<"request"> }) {
  const { prompt, claim } = request;
  if (prompt.kind !== "question" || claim?.answer.kind !== "question") return null;
  const given = new Map(claim.answer.answers.map((a) => [a.questionId, a]));
  const said = (q: (typeof prompt.questions)[number]) => {
    const a = given.get(q.id);
    const labels = (q.options ?? []).filter((o) => a?.optionIds.includes(o.id));
    return [...labels.map((o) => o.label), ...(a?.text ? [a.text] : [])].join(", ");
  };
  return (
    <div className={styles.rec}>
      <Icon
        name={given.size ? "check" : "x"}
        className={given.size ? styles.positive : styles.recIcon}
      />
      <span className={styles.recText}>
        {prompt.questions.map((q) => (
          <span key={q.id} className={styles.asked}>
            {q.text} <span className={styles.said}>{said(q) || "Skipped"}</span>
          </span>
        ))}
      </span>
      <span className={styles.meta}>{clockTime(claim.at)}</span>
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
