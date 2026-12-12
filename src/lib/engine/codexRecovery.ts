import type { CodexEvent } from "../codex";
import { useTaskStore } from "../taskStore";
import type { EngineHost } from "./host";
import type { CodexIntakeContext } from "./providerIntake";
import { createCodexTranscriptRecovery } from "./codexTranscriptRecovery";
import { applyRecoveredTerminal, terminalTurnStatus } from "./threadHealth";

type Identity = { threadId: string; turnId: string };
type Completion = Identity & { status: "completed" | "failed" | "interrupted" };
interface Snapshot {
  instance: string | null;
  active: Identity[];
  unresolved: string[];
  finished: Completion[];
  lost: (Identity & { instance: string })[];
}

// Subscribe before asking native for the current owners. A live transition
// during the read supersedes the snapshot. Ordinary deltas and approvals
// still need the snapshot to identify the turn they belong to.
export function createCodexRecovery(
  host: EngineHost, context: () => CodexIntakeContext, disposed: () => boolean,
  unresolved: Set<string>,
) {
  let runtime: string | null = null;
  const transcripts = createCodexTranscriptRecovery(host, context, disposed);
  const duringDiscovery = new WeakSet<CodexEvent>();
  const recovered = new Map<string, string>();
  let changed: Set<string> | undefined = new Set();
  let inactive: Set<string> | undefined = new Set();
  let liveTransitions: Set<string> | undefined = new Set();
  const key = (instance: string, thread: string) => JSON.stringify([instance, thread]);
  const acknowledge = (instance: string, threadId: string, turnId: string) => {
    // A failed acknowledgement can leave a receipt for the next reload.
    // Native compares all three IDs before removing it.
    void host.invoke("codex_observe_completion", { instance, threadId, turnId }).catch(() => {});
  };

  function observe(event: CodexEvent) {
    const id = event.params?.threadId;
    if (!changed || !event.runtimeInstance || typeof id !== "string") return;
    const status = (event.params?.status as { type?: string } | undefined)?.type;
    if (event.method === "turn/started" || event.method === "turn/completed") {
      duringDiscovery.add(event);
      changed.add(key(event.runtimeInstance, id));
      liveTransitions?.add(id);
    } else if (event.method === "thread/status/changed" && (status === "idle" || status === "systemError")) {
      inactive?.add(key(event.runtimeInstance, id));
    }
  }

  // The host may already have put the corresponding live events in a
  // batch when it took the snapshot. Do not reopen a recovered completion.
  function alreadyRecovered(event: CodexEvent): boolean {
    if (!runtime || event.runtimeInstance !== runtime
      || (event.method !== "turn/started" && event.method !== "turn/completed")) return false;
    const id = event.params?.threadId;
    const turn = (event.params?.turn as { id?: unknown } | undefined)?.id;
    return typeof id === "string" && typeof turn === "string" && recovered.get(id) === turn;
  }

  function applied(event: CodexEvent) {
    if (!event.runtimeInstance || (event.method !== "turn/completed" && event.method !== "turn/started")) return;
    const threadId = event.params?.threadId;
    const turnId = (event.params?.turn as { id?: unknown } | undefined)?.id;
    if (typeof threadId !== "string" || typeof turnId !== "string") return;
    const task = useTaskStore.getState().tasks[threadId];
    const completed = event.method === "turn/completed" && task?.lastCompletedTurnId === turnId;
    if (completed) acknowledge(event.runtimeInstance, threadId, turnId);
    // This transition may already have removed the receipt or invalidated
    // the ownership snapshot. Recover its rows only after runtime admission.
    if (duringDiscovery.has(event) && (completed || task?.activeTurnId === turnId)) {
      transcripts.schedule(event.runtimeInstance, threadId, turnId);
    }
    if (event.runtimeInstance === runtime && (completed || task?.activeTurnId === turnId)) unresolved.delete(threadId);
  }

  function restore(instance: string, row: Identity | Completion) {
    const { threadId, turnId } = row;
    if (disposed() || !threadId || !turnId || unresolved.has(threadId) || changed?.has(key(instance, threadId))) return;
    if (!("status" in row) && inactive?.has(key(instance, threadId))) return;
    const live = context();
    const store = useTaskStore.getState();
    const task = store.tasks[threadId];
    if (task?.pendingNativeActivationId || task?.retiredNativeTurnIds?.includes(turnId)
      || (task?.activeTurnId && task.activeTurnId !== turnId)
      || (!task?.activeTurnId && (task?.status === "starting" || task?.pendingTurnStartOrder !== undefined))
      || !live.admitRecoveredTurn?.(instance, threadId)) {
      unresolved.add(threadId);
      return;
    }
    if (task?.lastCompletedTurnId === turnId) {
      if ("status" in row) acknowledge(instance, threadId, turnId);
      transcripts.schedule(instance, threadId, turnId);
      return;
    }
    store.ensureTask(threadId, live.bindingFor(threadId));
    if ("status" in row) {
      const turn = { id: turnId, status: row.status, items: [] };
      const status = terminalTurnStatus(turn);
      if (!status || !applyRecoveredTerminal("codex", threadId, turnId, status)) return;
      recovered.set(threadId, turnId);
      live.onTurnCompleted(threadId, turn);
      acknowledge(instance, threadId, turnId);
    } else if (task?.activeTurnId !== turnId && store.setActiveTurn(threadId, turnId)) {
      store.setTaskStatus(threadId, "running");
    }
    transcripts.schedule(instance, threadId, turnId);
  }

  async function start() {
    try {
      const snapshot = await host.invoke<Snapshot>("codex_turn_snapshot");
      if (disposed()) return true;
      // A server can die while the window is absent. A confirmed cutoff
      // belongs to the previous instance, even if a replacement is online.
      const liveIds = new Set([...snapshot.active, ...snapshot.finished].map((row) => row.threadId));
      for (const id of snapshot.unresolved) liveIds.add(id);
      for (const row of snapshot.lost ?? []) {
        const { instance, threadId, turnId } = row;
        if (disposed()) return true;
        if (liveIds.has(threadId) || liveTransitions?.has(threadId)) continue;
        if (context().recoverCutoff?.(instance, threadId, turnId)) acknowledge(instance, threadId, turnId);
      }
      if (snapshot.instance === null) return true;
      runtime = snapshot.instance;
      for (const id of snapshot.unresolved) {
        if (!changed?.has(key(runtime, id)) && !inactive?.has(key(runtime, id))) unresolved.add(id);
      }
      for (const row of snapshot.active) restore(snapshot.instance, row);
      for (const row of snapshot.finished) restore(snapshot.instance, row);
      return true;
    } catch (reason) {
      if (!disposed()) context().onError(`Could not restore running Codex conversations: ${String(reason)}`);
      return false;
    } finally {
      changed = undefined;
      liveTransitions = undefined;
      inactive = undefined;
    }
  }

  return { start, observe, applied, alreadyRecovered, waitForTranscript: transcripts.wait };
}
