import type { EngineHost } from "./host";
import { pairedAnswerPending, savedQuestionAnswers } from "../agentQuestionRecords";
import { revokeThemeToolsForThread } from "../customThemes/store";
import { remoteQuestionResponse } from "../remote/host/questionActions";
import { submitCompanionQuestion } from "./mobileQuestions";
import { approvalChoices } from "../approvalChoices";
import type { JsonObject } from "../codex";
import { isRemoteMachineActive, useActiveMachine } from "../remote/activeMachine";
import { hasRemoteWork } from "../remote/host/engineOwners";
import { useTaskStore } from "../taskStore";
import { isVoiceInputLocked } from "../voiceInputLock";
import type { PendingApproval } from "../../types";

interface Connection {
  id: string;
  pairing: string;
  host: string;
  seconds: number;
}
interface Sync {
  paired: boolean;
  action: { kind: "draft"; text: string } | { kind: "decision"; challenge: string; allow: boolean }
    | { kind: "answer"; challenge: string; text: string } | null;
  request: string | null;
}

const labels = {
  idle: "Idle", running: "Working", starting: "Starting", error: "Failed", interrupted: "Interrupted", completed: "Completed",
};
const selected = (threadId: string) => !isRemoteMachineActive() && useTaskStore.getState().activeThreadId === threadId;

// Only an exact, current Codex command with a single-use grant and a plain
// denial. Keep network, broader permissions and all other requests on desktop.
function commandOffer(threadId: string) {
  const store = useTaskStore.getState(), task = store.tasks[threadId];
  if (isVoiceInputLocked() || hasRemoteWork(threadId) || !task?.activeTurnId) return null;
  // The pinned thread supplies its own first blocking request. A different
  // thread's modal can never supply an approval to this session.
  const approval = task.approvals.find((entry) =>
    entry.method !== "item/tool/requestUserInput" || entry.params.isBlocking !== false);
  if (!approval?.requestKey || approval.threadId !== threadId || approval.params.threadId !== threadId || !task.approvals.includes(approval)
    || approval.method !== "item/commandExecution/requestApproval") return null;
  const { command, cwd, turnId, reason, networkApprovalContext, additionalPermissions, grantRoot } = approval.params;
  if (turnId !== task.activeTurnId || networkApprovalContext != null || additionalPermissions != null || grantRoot != null
    || typeof command !== "string" || !command.trim() || typeof cwd !== "string" || !cwd.trim()
    || (reason != null && typeof reason !== "string")) return null;
  const text = command + cwd + (reason ?? "");
  if (text.length > 4096 || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/.test(text)) return null;
  const { choices, risk, note } = approvalChoices(approval);
  const accept = choices.find((choice) => choice.id === "accept" && choice.kind === "once" && !choice.confirm);
  const decline = choices.find((choice) => choice.id === "decline" && choice.kind === "deny" && !choice.confirm);
  if (risk || note || !accept || !decline) return null;
  return { approval, accept, decline, command, cwd, reason: reason ?? "" };
}

// Accept a single live, non-secret Codex question. Never infer permission
// to answer from an old transcript, an archived question or a request ID alone.
function questionOffer(threadId: string) {
  const store = useTaskStore.getState(), task = store.tasks[threadId];
  if (isVoiceInputLocked() || hasRemoteWork(threadId) || !task?.activeTurnId) return null;
  const approval = task.approvals.find((entry) => entry.method === "item/tool/requestUserInput" && entry.params.turnId === task.activeTurnId);
  if (!approval?.requestKey || approval.threadId !== threadId || approval.params.threadId !== threadId) return null;
  const { questions, itemId, isBlocking } = approval.params;
  if (!Array.isArray(questions) || questions.length !== 1 || !itemId || typeof itemId !== "string") return null;
  const question = questions[0] as JsonObject | undefined;
  if (!question || typeof question.id !== "string" || !question.id || question.id.length > 256
    || typeof question.question !== "string" || !question.question.trim() || question.question.length > 4096
    || [question.isSecret, question.secret, question.multiSelect, approval.params.isSecret, approval.params.secret]
      .some((flag) => flag !== undefined && flag !== false)) return null;
  const rows = question.options ?? [];
  if (!Array.isArray(rows) || rows.length > 8) return null;
  const options: Array<{ label: string; description: string }> = [];
  for (const row of rows) {
    if (!row || typeof row.label !== "string" || !row.label.trim() || row.label.length > 400
      || (row.description != null && (typeof row.description !== "string" || row.description.length > 1000))) return null;
    options.push({ label: row.label, description: row.description ?? "" });
  }
  const message = isBlocking === false ? task.messages.findLast((entry) => entry.questionRequestId === approval.id
    && entry.turnId === task.activeTurnId && entry.questionRequestItemId === itemId) : undefined;
  if (isBlocking === false && (!message || message.questions?.length !== 1 || message.questions[0].secret
    || message.questions[0].id !== question.id || pairedAnswerPending(threadId, message.id) || savedQuestionAnswers(threadId, message.id))) return null;
  const display = { title: question.question, options };
  return { approval, message, id: question.id, display, identity: JSON.stringify([approval.requestKey, itemId, question.id, display]) };
}

interface StartOptions {
  threadId: string;
  title: string;
  approvals: boolean;
  questions: boolean;
  onRespond: (request: PendingApproval, result: JsonObject) => Promise<void>;
}
type Host = Pick<EngineHost, "invoke">;
interface PhoneView {
  threadId: string | null;
  session: { host: string; pairing: string; until: number } | null;
  busy: boolean;
  paired: boolean;
  suggestion: string;
  error: string;
}
const EMPTY: PhoneView = {
  threadId: null, session: null, busy: false, paired: false, suggestion: "", error: "",
};
const STALE_AFTER = 20_000;
const REFRESH_MS = 1500;

function startSync(host: Host, id: string, deadline: number, options: StartOptions, controls: {
  disconnected: () => void;
  paired: () => void;
  hasDraft: () => boolean;
  receiveDraft: (text: string) => void;
}) {
  const { threadId, approvals, questions, title, onRespond } = options;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let lastContact = Date.now();
  let receipt: [string, string] | null = null;
  let offered: ReturnType<typeof commandOffer> = null, challenge = "";
  let question: ReturnType<typeof questionOffer> = null, questionChallenge = "";
  let disposed = false;
  // Selection can revoke a lease, but never redirects the projection or a
  // pending action. The lease belongs to exactly one thread until disposed.
  const active = () => !disposed && Date.now() < deadline && Date.now() - lastContact < STALE_AFTER;
  function stop() {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    clearTimeout(watchdog);
  }
  function expired() {
    if (disposed) return;
    stop();
    controls.disconnected();
  }
  const tick = async () => {
    const task = useTaskStore.getState().tasks[threadId];
    if (!active() || !task) return expired();
    clearTimeout(watchdog);
    watchdog = setTimeout(expired, Math.min(deadline - Date.now(), STALE_AFTER));
    const candidate = approvals ? commandOffer(threadId) : null;
    if (candidate?.approval !== offered?.approval || candidate?.command !== offered?.command || candidate?.cwd !== offered?.cwd || candidate?.reason !== offered?.reason) {
      challenge = candidate ? crypto.randomUUID() : "";
      offered = candidate;
    }
    const nextQuestion = questions && !candidate ? questionOffer(threadId) : null;
    if (nextQuestion?.approval !== question?.approval || nextQuestion?.identity !== question?.identity) {
      questionChallenge = nextQuestion ? crypto.randomUUID() : "";
      question = nextQuestion;
    }
    const messages = task.messages.slice(-6).filter((m) => m.text && m.provenance !== "mythra-notice")
      .map(({ role, text }) => ({ role, text: text.length > 6000 ? "… " + text.slice(-6000).replace(/^[\udc00-\udfff]/, "") : text }));
    const status = question ? "Question waiting" : task.approvals.length ? offered ? "Needs approval" : "Needs you on desktop" : labels[task.status];
    const snapshot = {
      status, messages, title: title.slice(0, 160).replace(/[\ud800-\udbff]$/, ""), hasDraft: controls.hasDraft(),
      progress: task.status === "running" ? task.activities.at(-1)?.title.slice(0, 240).replace(/[\ud800-\udbff]$/, "") ?? "" : "",
      question: question && { challenge: questionChallenge, ...question.display },
      approval: offered && { challenge, command: offered.command, cwd: offered.cwd, reason: offered.reason },
    };
    const response = await host.invoke<Sync>("companion_sync", { id, snapshot, receipt });
    if (!active()) return expired();
    lastContact = Date.now();
    if (response.paired) controls.paired();
    receipt = null;
    if (response.action && response.request) {
      const action = response.action;
      let outcome = "Request changed. Check the desktop.";
      if (action.kind === "draft" && !controls.hasDraft()) {
        controls.receiveDraft(action.text);
        outcome = "Draft ready for desktop review.";
      } else if (action.kind === "answer" && questions && question && action.challenge === questionChallenge) {
        const live = questionOffer(threadId);
        if (live && live.approval === question.approval && live.identity === question.identity
          && action.text.trim() && action.text.length <= 1000) {
          const answers = { [live.id]: [action.text] };
          question = null;
          try {
            const result = remoteQuestionResponse(live.approval, answers, undefined);
            const respond = () => {
              revokeThemeToolsForThread(threadId);
              return onRespond(live.approval, result);
            };
            if (live.message) await submitCompanionQuestion(threadId, live.message, answers, respond);
            else await respond();
            outcome = "Answer sent.";
          } catch { outcome = "Answer unconfirmed. Check the desktop."; }
        }
      } else if (action.kind === "decision" && approvals && offered && action.challenge === challenge) {
        const live = commandOffer(threadId);
        if (live && live.approval === offered.approval && live.command === offered.command && live.cwd === offered.cwd && live.reason === offered.reason) {
          const result = action.allow ? live.accept.response : live.decline.response;
          offered = null;
          try {
            await onRespond(live.approval, result);
            outcome = "Decision submitted. Check progress below.";
          } catch { outcome = "Decision unconfirmed. Check the desktop."; }
        }
      }
      receipt = [response.request, outcome];
    }
    if (!disposed) timer = setTimeout(() => void tick().catch(expired), receipt ? 0 : REFRESH_MS);
  };
  timer = setTimeout(() => void tick().catch(expired), 0);
  return stop;
}

/** One opt-in session per desktop engine. Construction does no I/O. Task
 * selection is consulted only to grant or revoke sharing, never to discover
 * the source for a poll or response. Native deadlines and the 45-second
 * native heartbeat remain authoritative even if this realm disappears. */
export function createMobileCompanion(host: Host) {
  let view = EMPTY;
  const observers = new Set<() => void>();
  let release: (() => void) | null = null;
  let starting = false;
  function publish(next: PhoneView) {
    if (view === next) return;
    view = next;
    for (const notify of observers) notify();
  }
  function stopNative(id: string) {
    // The session ID protects a replacement from a late cleanup.
    void host.invoke("companion_stop", { id }).catch(() => {});
  }
  function dispose() {
    release?.();
    publish(EMPTY);
  }
  function stop(threadId: string, error = "") {
    if (view.threadId !== threadId) return;
    release?.();
    publish({ ...EMPTY, threadId, suggestion: view.suggestion, error });
  }
  async function start(options: StartOptions) {
    const { threadId, approvals, questions } = options;
    if (release || view.suggestion || !selected(threadId) || !useTaskStore.getState().tasks[threadId]) return;
    if (starting) {
      publish({ ...EMPTY, threadId, error: "Waiting for the previous session to close. Try again shortly." });
      return;
    }
    starting = true;
    const started = Date.now();
    let stopPolling: (() => void) | undefined;
    let nativeId: string | undefined;
    const retired = () => release !== cleanup;
    const revoke = () => {
      if (retired()) return;
      if (!selected(threadId) || !useTaskStore.getState().tasks[threadId]) dispose();
    };
    const detachThread = useTaskStore.subscribe((state, previous) => {
      if (state.activeThreadId !== previous.activeThreadId || !state.tasks[threadId]) revoke();
    });
    const detachMachine = useActiveMachine.subscribe(revoke);
    const expired = () => { if (!retired()) stop(threadId, "Phone session ended."); };
    const deadline = setTimeout(expired, STALE_AFTER);
    function cleanup() {
      if (retired()) return;
      release = null;
      clearTimeout(deadline);
      detachMachine();
      detachThread();
      stopPolling?.();
      if (nativeId) stopNative(nativeId);
    }
    release = cleanup;
    publish({ ...EMPTY, threadId, busy: true });
    try {
      const connection = await host.invoke<Connection>("companion_start", { approvals, questions });
      if (retired()) { stopNative(connection.id); return; }
      nativeId = connection.id;
      clearTimeout(deadline);
      if (Date.now() - started >= STALE_AFTER) return expired();
      const until = started + Math.min(1200, connection.seconds) * 1000;
      const session = { host: connection.host, pairing: connection.pairing, until };
      stopPolling = startSync(host, nativeId, until, options, {
        disconnected: expired,
        hasDraft: () => Boolean(view.suggestion),
        receiveDraft: (suggestion) => {
          if (!retired() && !view.suggestion) publish({ ...view, suggestion });
        },
        paired: () => {
          if (!retired() && view.session && !view.paired) {
            publish({ ...view, paired: true, session: { ...view.session, pairing: "" } });
          }
        },
      });
      publish({ ...view, session, busy: false });
    } catch {
      if (!retired()) stop(threadId, "Couldn’t open a local phone session. Try again.");
    } finally { starting = false; }
  }
  return {
    start, stop, dispose,
    getSnapshot: () => view,
    subscribe(listener: () => void) {
      observers.add(listener);
      return () => { observers.delete(listener); };
    },
    dismiss(threadId: string) { if (view.threadId === threadId) dispose(); },
    clearDraft(threadId: string, expected: string, insert?: (text: string) => boolean) {
      if (!selected(threadId) || view.threadId !== threadId || view.suggestion !== expected || !expected) return false;
      if (insert && !insert(expected)) return false;
      publish({ ...view, suggestion: "" });
      return true;
    },
  };
}
