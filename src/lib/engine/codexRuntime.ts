import type { CodexEvent } from "../codex";
import type { NativeAgentLink } from "../nativeAgentLinks";
import { isSubAgentWorkerActive, workerStatusFromAgentRecord } from "../subAgentActivity";
import { useTaskStore } from "../taskStore";
import type { EngineHost } from "./host";

interface RuntimeEvent {
  alive: boolean;
  instance: string;
  runtimeInstance?: string;
  threadIds?: string[];
  cutoffConfirmed?: boolean;
}
interface RestartEvent {
  previous: string;
  replacement?: string;
  phase: "reconnecting" | "reconnected" | "paused" | "failed";
}
type Links = Record<string, NativeAgentLink>;
interface RuntimeContext {
  isLocalProvider(id: string): boolean;
  mayRecover(id: string): boolean;
  persistNativeAgentLinks(update: (current: Links) => Links): void;
  onRuntimeAvailable(instance: string): void;
  onStatus(message: string): void;
  onError(message: string): void;
}

const disconnected = "The Codex CLI disconnected during this task. Check the conversation and changed files before retrying.";

/** Process identity lives with the workspace, including for unselected threads
 * and LAN commands. Observing an event must never launch a provider. */
export function createCodexRuntime(
  host: EngineHost,
  interruptCheckpoint: (threadId: string, turnId?: string) => Promise<void>,
) {
  let context: RuntimeContext;
  const owners = new Map<string, string>();
  const retired = new Set<string>();
  const known = new Set<string>();
  let active: string | null = null;
  let generation = 0;

  function activate(instance: string) {
    if (!instance || retired.has(instance)) return false;
    if (known.has(instance) && active && active !== instance && !retired.has(active)) return false;
    if (active !== instance) generation++;
    active = instance;
    known.add(instance);
    return true;
  }

  function own(threadId: string, instance: string, foreground = true) {
    if (retired.has(instance)) return;
    if (foreground && !activate(instance)) return;
    if (!foreground && active !== instance && owners.get(threadId) === active) return;
    known.add(instance);
    owners.set(threadId, instance);
  }

  function admitRuntimeEvent(event: CodexEvent): boolean | "defer" {
    const instance = event.runtimeInstance;
    if (!instance) return event.method === "mythra/openrouterCharge";
    if (retired.has(instance)) return false;
    if (!active || retired.has(active)) return "defer";
    const params = event.params;
    const thread = params?.thread as { id?: unknown } | undefined;
    const id = params?.threadId ?? params?.thread_id ?? thread?.id;
    if (active === instance) {
      if (typeof id === "string") owners.set(id, instance);
      return true;
    }
    if (typeof id !== "string" || owners.get(id) !== instance) {
      return known.has(instance) ? false : "defer";
    }
    // An older process with unconfirmed cutoff may finish its own turn.
    // Never accept a global, approval or ID-less status on its behalf.
    const turn = params?.turn as { id?: unknown } | undefined;
    const turnId = params?.turnId ?? params?.turn_id ?? turn?.id;
    return event.id === undefined && typeof turnId === "string"
      && useTaskStore.getState().tasks[id]?.activeTurnId === turnId;
  }

  async function resolveRuntimeEpoch(candidate?: string) {
    const version = generation;
    const instance = await host.invoke<string | null>("codex_observed_runtime");
    if (version !== generation) return;
    if (instance && !retired.has(instance)) {
      active = instance;
      known.add(instance);
    }
    if (candidate && instance) known.add(candidate);
  }

  function admitRecoveredTurn(instance: string, id: string) {
    if (!context.mayRecover(id) || (active && !retired.has(active) && active !== instance)) return false;
    const owner = owners.get(id);
    if ((owner && owner !== instance) || !activate(instance)) return false;
    owners.set(id, instance);
    return true;
  }

  function settleAgents(ids: Set<string>) {
    if (!ids.size) return;
    context.persistNativeAgentLinks((links) => {
      let next = links;
      for (const id of ids) {
        const link = links[id];
        if (!link || link.runtime === "claude" || link.provider === "claude" || link.provider === "cursor"
          || owners.has(id) || !isSubAgentWorkerActive(workerStatusFromAgentRecord(link.status ?? "unknown"))) continue;
        if (next === links) next = { ...links };
        next[id] = { ...link, status: "error", finishedAt: Date.now() };
      }
      return next;
    });
  }

  function interrupt(id: string, turnId?: string) {
    const store = useTaskStore.getState();
    if (!store.completeTurn(id, turnId, "error")) return false;
    store.setTaskStatus(id, "error", disconnected);
    if (turnId) store.upsertActivity(id, {
      id: `codex-disconnected-${turnId}`, turnId, kind: "warning", status: "failed",
      title: "Codex disconnected during this run", detail: disconnected,
    });
    void interruptCheckpoint(id, turnId);
    return true;
  }

  function recoverCutoff(instance: string, id: string, turnId: string) {
    const task = useTaskStore.getState().tasks[id];
    if (!context.mayRecover(id) || (owners.has(id) && owners.get(id) !== instance)
      || task?.pendingNativeActivationId || task?.retiredNativeTurnIds?.includes(turnId)
      || (task?.activeTurnId && task.activeTurnId !== turnId)
      || (task?.status === "starting" && !task.activeTurnId)) return false;
    retired.add(instance);
    owners.delete(id);
    if (task?.lastCompletedTurnId === turnId) return true;
    if (!interrupt(id, turnId)) return false;
    settleAgents(new Set([id]));
    return true;
  }

  function observe(payload: RuntimeEvent) {
    const instance = payload.runtimeInstance ?? payload.instance;
    if (!instance || retired.has(instance)) return;
    generation++;
    if (payload.alive) {
      if (activate(instance)) context.onRuntimeAvailable(instance);
      return;
    }
    const ids = new Set(payload.threadIds ?? []);
    for (const [id, owner] of owners) if (owner === instance) ids.add(id);
    const store = useTaskStore.getState();
    if (payload.cutoffConfirmed !== true) {
      for (const id of ids) {
        if ((owners.has(id) && owners.get(id) !== instance) || context.isLocalProvider(id)) continue;
        store.upsertActivity(id, {
          id: `runtime-cutoff-uncertain-${instance}`, kind: "warning", title: "Couldn’t confirm the old run stopped",
          detail: "The Codex CLI connection ended. Mythra Code is waiting for confirmation that its process stopped.",
        });
      }
      context.onError("The Codex CLI connection ended. Its work remains active until Mythra Code can confirm the process stopped.");
      return;
    }
    retired.add(instance);
    const settled = new Set<string>();
    for (const id of ids) {
      if ((owners.has(id) && owners.get(id) !== instance) || context.isLocalProvider(id)) continue;
      // A late cutoff cannot govern an unclaimed task on a replacement.
      if (!owners.has(id) && active && active !== instance) continue;
      settled.add(id);
      const task = useTaskStore.getState().tasks[id];
      const dropped = task?.approvals.filter((approval) => !approval.method.startsWith("claude/")
        && !approval.method.startsWith("cursor/") && !approval.method.startsWith("openkiwi/")) ?? [];
      for (const approval of dropped) store.resolveApproval(id, approval.id);
      if (dropped.length) store.upsertActivity(id, {
        id: `approvals-dropped-${instance}`, kind: "warning", title: "Approval requests expired",
        detail: "The Codex CLI process that owned these approvals disconnected. New work must request any still-needed approval again.",
      });
      owners.delete(id);
      if (task?.status !== "running" && task?.status !== "starting") continue;
      if (interrupt(id, task.activeTurnId) && task.activeTurnId) {
        void host.invoke("codex_observe_completion", { instance, threadId: id, turnId: task.activeTurnId }).catch(() => {});
      }
    }
    settleAgents(settled);
  }

  function report(event: RestartEvent) {
    if (event.phase === "reconnected") {
      if (!active || active !== event.replacement || retired.has(active)) return;
      context.onStatus("Ready");
      context.onError("The Codex CLI restarted. Check interrupted runs before resending anything.");
    } else if (!active || active === event.previous) {
      if (event.phase === "reconnecting") context.onStatus("Codex CLI disconnected — reconnecting");
      else {
        context.onStatus("Connection issue");
        context.onError(event.phase === "paused"
          ? "The Codex CLI stopped again. Automatic restarts are paused. Check the runtime in Settings."
          : "The Codex CLI could not restart. Check the runtime in Settings.");
      }
    }
  }

  async function subscribeRuntime(detached: () => boolean) {
    let disposed = false;
    const stop = await host.listen<RuntimeEvent>("codex-runtime", (event) => { if (!disposed && !detached()) observe(event); });
    try {
      const stopRecovery = await host.listen<RestartEvent>("codex-recovery", (event) => { if (!disposed && !detached()) report(event); });
      return () => { disposed = true; generation++; stopRecovery(); stop(); };
    } catch (error) {
      disposed = true;
      stop();
      throw error;
    }
  }

  return {
    update(next: RuntimeContext) { context = next; },
    get active() { return active; },
    isRetired: (id: string) => retired.has(id),
    own,
    inherit(parent: string, child: string) {
      const owner = owners.get(parent);
      if (owner) own(child, owner, false);
    },
    intake: { subscribeRuntime, admitRuntimeEvent, resolveRuntimeEpoch, admitRecoveredTurn, recoverCutoff },
  };
}
