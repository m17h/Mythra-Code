import { subscribeEngineClock } from "./clock";
import { recoverMissedOutput } from "./providerRecovery";
import { rpc } from "../codex";
import { claudeTurnTerminalReceipt, isClaudeTurnSettled, type ClaudeEvent } from "../claude";
import { cursorTurnState, isCursorTurnSettled } from "../cursor";
import { hasProviderStopIntent } from "../providerStopIntent";
import { agentMessagePhase } from "../threadTimeline";
import { isClaudeThread, isCursorThread } from "../threadProvider";
import { isPaginatedHistoryUnsupported, normalizeThreadTurnsPage } from "../threadHistory";
import { useTaskStore, type TaskStatus, type ThreadTaskState } from "../taskStore";
import type { Thread, Turn } from "../../types";

export const THREAD_HEALTH_INTERVAL_MS = 30_000;
export const THREAD_HEALTH_STALE_MS = 45_000;

type TerminalStatus = Extract<TaskStatus, "completed" | "interrupted" | "error">;
type Runtime = "codex" | "claude" | "cursor";

export interface ThreadHealthContext {
  runtimeAvailable: boolean;
  threadFor: (threadId: string) => Thread | undefined;
  /** Terminal receipts go through the live router, including its Stop guards. */
  deliverClaudeEvent?: (event: ClaudeEvent) => void;
  onProviderTurnCompleted?: (runtime: Runtime, threadId: string, turnId?: string) => void;
}

export function terminalTurnStatus(turn: Turn | undefined): TerminalStatus | null {
  switch (turn?.status) {
    case "completed": return "completed";
    case "interrupted": return "interrupted";
    case "failed": return "error";
    // A runtime can add a status before the frontend learns its meaning.
    default: return null;
  }
}

/** A health probe needs one status record, not a potentially multi-megabyte
 * transcript. Retain the full read only for app-server compatibility. */
export async function latestCodexTurn(threadId: string): Promise<Turn | undefined> {
  try {
    const page = normalizeThreadTurnsPage(await rpc<unknown>("thread/turns/list", {
      threadId,
      limit: 1,
      sortDirection: "desc",
      itemsView: "summary",
    }));
    if (page) return page.data[0];
  } catch (reason) {
    if (!isPaginatedHistoryUnsupported(reason)) throw reason;
  }
  const result = await rpc<{ thread: Thread }>("thread/read", { threadId, includeTurns: true });
  return result.thread.turns?.at(-1);
}

function runtimeOf(thread: Thread | undefined): Runtime | undefined {
  if (!thread) return;
  return isClaudeThread(thread) ? "claude" : isCursorThread(thread) ? "cursor" : "codex";
}

interface Probe {
  threadId: string;
  turnId: string;
  runtime: Runtime;
  current: () => boolean;
  context: () => ThreadHealthContext;
}

/** Keep any local text already received. A provider summary can omit output
 * or contain only a prefix, even for a confirmed completed turn. */
function recoverFinalAnswer(threadId: string, turn: Turn): boolean {
  const store = useTaskStore.getState();
  const messages = store.tasks[threadId].messages;
  const item = turn.items?.slice().reverse().find((entry) => agentMessagePhase(entry) === "final");
  if (item?.id && typeof item.text === "string" && item.text.trim()) {
    const existing = messages.find((entry) => entry.id === item.id);
    if (!existing || (existing.role === "assistant" && existing.turnId === turn.id
      && existing.streaming && item.text.startsWith(existing.text))) {
      store.completeMessage(threadId, {
        id: item.id, role: "assistant", text: item.text, phase: "final", turnId: turn.id, turnStatus: "completed",
      });
      return true;
    }
  }
  return messages.some((entry) => entry.role === "assistant" && entry.turnId === turn.id
    && entry.phase === "final" && !entry.streaming && Boolean(entry.text.trim()));
}

function recoveryNotice(runtime: Runtime, status: TerminalStatus, finalAvailable: boolean) {
  if (runtime !== "codex") {
    const provider = runtime === "claude" ? "Claude" : "Cursor";
    return {
      title: "Run ended without a confirmed result",
      detail: `${provider} is no longer running this turn. Its final result was unavailable. Inspect the saved conversation and changed files before retrying.`,
    };
  }
  if (status === "error") return {
    title: "Run failed",
    detail: "The provider confirmed that this turn failed while Mythra Code was waiting for its final update. Review the last recorded steps before retrying.",
  };
  if (status === "interrupted") return {
    title: "Run interrupted",
    detail: "The provider confirmed that this turn was interrupted. Changes made before it stopped may still be in your project.",
  };
  return {
    title: "Run completion recovered",
    detail: finalAvailable
      ? "The provider confirmed completion after the last update was missed."
      : "The provider confirmed completion, but the final answer could not be verified from its summary. Reopen the conversation to check the saved history.",
  };
}

function settle(probe: Probe, status: TerminalStatus, turn?: Turn) {
  const { threadId, turnId, runtime } = probe;
  const store = useTaskStore.getState();
  // A buffered token may still be waiting for the next paint after a wake.
  // If flushing changes the probed task, let normal event delivery win.
  store.flushDeltas();
  if (!probe.current()) return;
  if (applyRecoveredTerminal(runtime, threadId, turnId, status, turn)) {
    probe.context().onProviderTurnCompleted?.(runtime, threadId, turnId);
  }
}

/** Both a native receipt and a provider history probe can prove a terminal
 * state. Only the caller with current ownership may invoke completion effects. */
export function applyRecoveredTerminal(runtime: Runtime, threadId: string, turnId: string, status: TerminalStatus, turn?: Turn): boolean {
  const store = useTaskStore.getState();
  const finalAvailable = status === "completed" && turn?.id === turnId && recoverFinalAnswer(threadId, turn);
  if (!store.completeTurn(threadId, turnId, status)) return false;
  const notice = recoveryNotice(runtime, status, finalAvailable);
  if (status === "error") store.setTaskStatus(threadId, "error", notice.detail);
  store.upsertActivity(threadId, {
    id: `thread-health-${turnId}`, turnId, kind: "warning", ...notice,
    ...(status === "error" ? { status: "failed" } : {}),
  });
  return true;
}

async function reconcile(probe: Probe) {
  const { threadId, turnId, runtime, current, context } = probe;
  if (runtime === "codex") {
    const latest = await latestCodexTurn(threadId);
    if (!current() || latest?.id !== turnId) return;
    const status = terminalTurnStatus(latest);
    if (status) settle(probe, status, latest);
    return;
  }

  await recoverMissedOutput(runtime, threadId, turnId);
  if (!current()) return;
  // Liveness alone goes false during launch and cutoff. Native settlement
  // also excludes still-pending starts, replacements and uncertain shutdowns.
  const ended = runtime === "claude" ? await isClaudeTurnSettled(threadId) : await isCursorTurnSettled(threadId);
  if (!ended || !current()) return;
  if (runtime === "claude") {
    const message = await claudeTurnTerminalReceipt(threadId, turnId);
    if (!current()) return;
    if (message) {
      context().deliverClaudeEvent?.({ threadId, turnId, message });
      return;
    }
  } else {
    const owner = await cursorTurnState(threadId);
    if (!current() || (owner && (owner.turnId !== turnId || owner.phase !== "completed"))) return;
    // Cursor can publish the last batch between the initial journal read
    // and process settlement. Give it one last chance before reporting loss.
    await recoverMissedOutput(runtime, threadId, turnId);
  }
  if (current()) settle(probe, "error");
}

function canProbe(task: ThreadTaskState, now: number) {
  return (task.status === "starting" || task.status === "running")
    && task.activeTurnId && !task.pendingNativeActivationId
    && !task.retiredNativeTurnIds?.includes(task.activeTurnId)
    && now - task.updatedAt >= THREAD_HEALTH_STALE_MS;
}

/**
 * The owner supplies live context and owns start/dispose. Each cycle has
 * its own identity so an old IPC reply cannot act after a restart. A slow
 * provider does not hold up the health of unrelated conversations.
 */
export function createThreadHealth(context: () => ThreadHealthContext) {
  type Session = { stop?: () => void };
  let active: Session | undefined;
  return {
    start() {
      if (active) return;
      const session: Session = {};
      active = session;
      const busy = new Set<string>();
      const tick = () => {
        if (active !== session) return;
        const now = Date.now();
        for (const task of Object.values(useTaskStore.getState().tasks)) {
          const { threadId, activeTurnId: turnId } = task;
          if (!turnId || busy.has(threadId) || !canProbe(task, now)) continue;
          const runtime = runtimeOf(context().threadFor(threadId));
          if (!runtime) continue;
          // Reference equality also detects updates in the same millisecond,
          // including a pending approval or the beginning of a new run.
          const current = () => active === session && useTaskStore.getState().tasks[threadId] === task
            && runtimeOf(context().threadFor(threadId)) === runtime
            && (runtime !== "codex" || context().runtimeAvailable)
            && !hasProviderStopIntent(threadId, turnId);
          if (!current()) continue;
          busy.add(threadId);
          void reconcile({ threadId, turnId, runtime, context, current })
            // A failed read proves nothing about whether a provider ended.
            .catch(() => undefined)
            .finally(() => busy.delete(threadId));
        }
      };
      session.stop = subscribeEngineClock(tick);
      tick();
    },
    dispose() {
      const session = active;
      active = undefined;
      session?.stop?.();
    },
  };
}
