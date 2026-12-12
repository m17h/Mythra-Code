import type { Thread, Turn } from "../../types";
import { captureHistoryReadBoundary, drainTaskDeltas, useTaskStore } from "../taskStore";
import {
  EMPTY_THREAD_HISTORY, INITIAL_THREAD_TURN_LIMIT, isPaginatedHistoryUnsupported,
  normalizeThreadTurnsPage, turnsFromDescendingPage, type ThreadHistoryState,
} from "../threadHistory";
import { timelineFromTurns } from "../threadTimeline";
import type { EngineHost } from "./host";
import type { CodexIntakeContext } from "./providerIntake";

interface HistoryWindow {
  turns: Turn[];
  history: ThreadHistoryState;
}

/** These are reads against the observed server only. Never resume the thread,
 * reconfigure its tools, or route history items as provider events. */
async function readWindow(host: Pick<EngineHost, "invoke">, instance: string, threadId: string, current: () => boolean): Promise<HistoryWindow | undefined> {
  const identity = { threadId, expectedRuntimeInstance: instance };
  try {
    const page = normalizeThreadTurnsPage(await host.invoke("codex_rpc", {
      method: "thread/turns/list",
      params: { ...identity, limit: INITIAL_THREAD_TURN_LIMIT, sortDirection: "desc", itemsView: "summary" },
    }));
    if (page) return {
      turns: turnsFromDescendingPage(page),
      history: { nextCursor: page.nextCursor, hasMore: Boolean(page.nextCursor), loading: false, paginated: true },
    };
  } catch (reason) {
    if (!isPaginatedHistoryUnsupported(reason)) throw reason;
  }
  if (!current()) return;
  const { thread } = await host.invoke<{ thread: Thread }>("codex_rpc", {
    method: "thread/read", params: { ...identity, includeTurns: true },
  });
  if (thread.id !== threadId || !Array.isArray(thread.turns)) return;
  return { turns: thread.turns, history: { ...EMPTY_THREAD_HISTORY } };
}

/** Native identity and permission recovery never wait behind a history read.
 * Limit simultaneous reads, including compatibility reads of large threads. */
export function createCodexTranscriptRecovery(
  host: EngineHost, context: () => CodexIntakeContext, disposed: () => boolean,
) {
  const jobs = new Map<string, { instance: string; turnId: string; promise: Promise<void> }>();
  const slots: Promise<void>[] = Array.from({ length: 4 }, () => Promise.resolve());
  let nextSlot = 0;

  async function hydrate(instance: string, threadId: string, turnId: string) {
    const taskFor = () => useTaskStore.getState().tasks[threadId];
    function current() {
      const task = taskFor();
      // A selection, older-page load or rollback owns its own history window.
      // Recovery only fills the initially empty window after a reload.
      return !disposed() && task?.history === EMPTY_THREAD_HISTORY && !task.pendingNativeActivationId
        && task.pendingTurnStartOrder === undefined && !task.retiredNativeTurnIds?.includes(turnId)
        && (task.activeTurnId ? task.activeTurnId === turnId
          : task.lastCompletedTurnId === turnId && task.status !== "starting" && task.status !== "running")
        && Boolean(context().admitRecoveredTurn?.(instance, threadId));
    }
    if (!current()) return;
    // The read boundary is the empty renderer at subscription time. Even a
    // delta received *before* discovery is newer than that boundary. Preserve
    // those rows, live requests and diagnostics when the same IDs occur.
    const boundary = captureHistoryReadBoundary(undefined);
    const page = await readWindow(host, instance, threadId, current);
    const latest = page?.turns.at(-1);
    if (!page || !latest || latest.id !== turnId || !current()) return;
    if (await host.invoke<string | null>("codex_observed_runtime") !== instance || !current()) return;
    drainTaskDeltas();
    if (!current()) return;
    const task = taskFor();
    // History may already know a terminal state while its event is in flight,
    // or lag a completion we just observed. The lifecycle owns that decision.
    const terminal = task.lastCompletedTurnStatus;
    const status: Turn["status"] = task.activeTurnId === turnId ? "inProgress"
      : terminal === "error" ? "failed" : terminal === "interrupted" ? "interrupted" : "completed";
    const turns = [...page.turns.slice(0, -1), { ...latest, status }];
    const timeline = timelineFromTurns(turns, { includeContextCompaction: context().providerFor(threadId) === "openai" });

    // A stream already in progress at reload can begin here with a suffix.
    // Only adopt a longer same-item answer if it contains that entire suffix.
    // Never guess where to splice two unsequenced strings together.
    const observed = new Map(task.messages.map((row) => [row.id, row]));
    const messageSnapshots = new Map(boundary.messageSnapshots);
    for (const row of timeline.messages) {
      if (row.role !== "assistant" || row.turnId !== turnId || !row.text) continue;
      const live = observed.get(row.id);
      if (!live || live.role !== "assistant" || live.turnId !== turnId || live.questions?.length) continue;
      if (row.text.length > live.text.length && row.text.endsWith(live.text)
        && (live.streaming || status === "completed" && latest.status === "completed")) {
        messageSnapshots.set(row.id, live);
        row.streaming = status === "inProgress" && live.streaming;
      }
    }

    // Correct the temporary receipt explanation in the same hydration.
    // Re-emitting it as a live activity could mark a read thread unread again.
    const activitySnapshots = new Map(boundary.activitySnapshots);
    const notice = task.activities.find((row) => row.id === `thread-health-${turnId}` && row.turnId === turnId);
    if (notice && status === "completed" && latest.status === "completed"
      && timeline.messages.some((row) => row.turnId === turnId && row.role === "assistant"
        && row.phase === "final" && row.text.trim()
        && (!observed.has(row.id) || messageSnapshots.has(row.id) || observed.get(row.id)?.text === row.text))) {
      activitySnapshots.set(notice.id, notice);
      const afterLastItem = turns.reduce((order, turn) => order + turn.items.length, 1);
      timeline.activities.push({ ...notice, timelineOrder: afterLastItem,
        detail: "The provider confirmed completion and the final answer was recovered." });
    }
    useTaskStore.getState().hydrateTask(threadId, timeline.messages, timeline.activities,
      task.workspacePath ?? context().bindingFor(threadId), page.history,
      { ...boundary, messageSnapshots, activitySnapshots }, { preserveUnread: true });
  }

  function schedule(instance: string, id: string, turnId: string) {
    const existing = jobs.get(id);
    if (disposed() || (existing?.instance === instance && existing.turnId === turnId)) return;
    const slot = nextSlot++ % slots.length;
    const promise = slots[slot].then(() => hydrate(instance, id, turnId)).catch(() => {
      // The provider remains the source of history. A failed background read
      // must neither strand the turn nor block opening it normally.
    }).finally(() => {
      if (jobs.get(id)?.promise === promise) jobs.delete(id);
    });
    slots[slot] = promise;
    jobs.set(id, { instance, turnId, promise });
  }

  return { schedule, wait: (id: string) => jobs.get(id)?.promise };
}

export { readWindow as readCodexHistoryWindow };
