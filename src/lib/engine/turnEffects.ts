import type { ChatMessage, Provider, Thread } from "../../types";
import { recordThreadCost } from "../costLedger";
import type { NativeAgentLink } from "../nativeAgentLinks";
import { basename, normalizedProjectPath } from "../paths";
import { useTaskStore, type ThreadTaskState } from "../taskStore";
import { threadBelongsToWorkspace } from "../threadList";
import { modelForProvider, providerFromThread } from "../threadProvider";
import { annotateThreadUsage, pricingForModel, usageForThread } from "../usageLedger";
import { isMythraNoticeMessage } from "../userMessageEcho";

export type TurnRuntime = "codex" | "claude" | "cursor";

interface TurnEffectPorts {
  finalizeRunCheckpoint: (threadId: string, turnId?: string) => Promise<void>;
  flushTranscript: (threadId: string) => Promise<void>;
}

interface TurnPresentation {
  onPreview: (thread: Thread) => void;
  onMissingThread: () => void;
  onProviderRepair: () => void;
  notificationsEnabled: () => boolean;
  watchedThreadId: () => string | null;
  allowNotification: () => Promise<boolean>;
  notify: (title: string, body: string) => void;
  refreshQuota: () => void;
  refreshDiff: (threadId: string, executionPath: string) => void;
}

type NativeLinks = Record<string, NativeAgentLink>;

export interface TurnEffectsContext {
  knownThread: (id: string) => Thread | undefined;
  visibleThread: (id: string) => Thread | undefined;
  projectBindings: () => Record<string, string>;
  nativeLink: (id: string) => NativeAgentLink | undefined;
  persistNativeAgentLinks: (update: (current: NativeLinks) => NativeLinks) => void;
  configuredModel: (id: string) => string | undefined;
  activeModel: (id: string) => string | undefined;
  pricingModel: (provider: Provider, model: string) => string;
  workspacePath?: string;
  runtimeAvailable: boolean;
  executionPathFor: (id: string, projectPath: string) => string;
  autoArchive: (id: string) => void;
  takeProviderRepair: (id: string) => boolean;
  rememberThread: (thread: Thread) => void;
  recordError: (message: string) => void;
  presentation: TurnPresentation;
}

function settleNativeChild(context: TurnEffectsContext, threadId: string) {
  const status = useTaskStore.getState().statuses[threadId] ?? "completed";
  if (status === "starting" || status === "running") return;
  context.persistNativeAgentLinks((current) => {
    const link = current[threadId];
    return link ? { ...current, [threadId]: { ...link, status, finishedAt: Date.now() } } : current;
  });
}

function recordCodexUsage(threadId: string, thread: Thread | undefined, path: string | undefined, context: TurnEffectsContext) {
  const provider = providerFromThread(thread, "openai");
  const native = context.nativeLink(threadId);
  // An unknown native worker model must never inherit its parent's price.
  const selected = native ? native.model?.trim() || ""
    : context.configuredModel(threadId)?.trim() || thread?.model?.trim() || (context.activeModel(threadId) ?? modelForProvider(provider, ""));
  const model = context.pricingModel(provider, selected);
  const projectPath = path ? normalizedProjectPath(path) : undefined;
  annotateThreadUsage(threadId, { provider, model, projectPath, pricing: pricingForModel(provider, model) });
  if (provider === "openrouter") {
    const cost = usageForThread(threadId)?.estimatedCost;
    if (cost != null) recordThreadCost(threadId, projectPath ?? "", cost);
  }
}

function updatePreview(thread: Thread, messages: readonly ChatMessage[]): Thread {
  let preview = thread.preview;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "user" || isMythraNoticeMessage(message)) continue;
    preview = message.text.slice(0, 140) || preview;
    break;
  }
  return { ...thread, preview, updatedAt: Math.floor(Date.now() / 1000) };
}

/**
 * The workspace owns completion receipts across renderer reattachments. Call
 * after the router seals a turn and records terminal diagnostics. Observing
 * status changes directly would flush transcripts before those rows exist.
 */
export function createTurnEffects(ports: TurnEffectPorts) {
  const seen = new Set<string>();
  let context: TurnEffectsContext | undefined;
  function read() {
    if (!context) throw new Error("Publish the completion context before starting provider intake.");
    return context;
  }

  function notify(runtime: TurnRuntime, threadId: string, task: ThreadTaskState | undefined, thread: Thread | undefined, folder?: string) {
    if (!task) return;
    const { status, lastCompletedTurnId, agentRunId } = task;
    const outcome = status === "error" ? "failed" : status === "interrupted" ? "was interrupted"
      : status === "completed" ? "finished" : null;
    const current = () => {
      const ui = read().presentation;
      const state = useTaskStore.getState();
      const latest = state.tasks[threadId];
      // A parent waiting for its children owns its own final notification.
      return ui.notificationsEnabled() && ui.watchedThreadId() !== threadId && !state.parentRuns[threadId]
        && latest?.status === status && latest.lastCompletedTurnId === lastCompletedTurnId && latest.agentRunId === agentRunId;
    };
    if (!outcome || !current()) return;
    const fallback = runtime === "codex" ? "A background task" : runtime === "claude" ? "Claude task" : "Cursor task";
    const label = thread?.name || thread?.preview || fallback;
    const project = folder ? basename(folder) : null;
    // Permission may take longer than the next turn. Re-read both the view
    // and the task before publishing a notification for this exact result.
    void read().presentation.allowNotification().then((granted) => {
      if (!granted || !current()) return;
      read().presentation.notify(
        outcome === "finished" ? "Mythra Code task complete" : "Mythra Code needs your attention",
        `“${label}” ${outcome}${project ? ` in ${project}` : ""}.`,
      );
    }).catch(() => {});
  }

  function onProviderTurnCompleted(runtime: TurnRuntime, threadId: string, turnId?: string) {
    const task = useTaskStore.getState().tasks[threadId];
    // A delayed receipt can seal a historical row without owning the newer
    // turn's checkpoint. Recovery and provider intake can also race.
    if (turnId && ((task?.activeTurnId && task.activeTurnId !== turnId)
      || (task?.status === "starting" && !task.activeTurnId && task.lastCompletedTurnId === turnId))) return;
    const current = read();
    // A native child can settle without ever receiving a provider turn ID.
    if (turnId) {
      const key = JSON.stringify([runtime, threadId, turnId]);
      if (seen.has(key)) return;
      seen.add(key);
      if (seen.size > 1024) seen.delete(seen.values().next().value!);
    }

    const ui = current.presentation;
    const known = current.knownThread(threadId);
    const thread = runtime === "codex" ? current.visibleThread(threadId) ?? known : known;
    const path = current.projectBindings()[threadId];
    const folder = path && !path.includes("normal-chats") ? path : undefined;
    if (runtime !== "cursor") settleNativeChild(current, threadId);
    void ports.finalizeRunCheckpoint(threadId, turnId);
    current.autoArchive(threadId);

    if (runtime === "codex") {
      if (current.takeProviderRepair(threadId)) {
        ui.onProviderRepair();
        return;
      }
      notify(runtime, threadId, task, thread, folder);
      recordCodexUsage(threadId, thread, path, current);
      ui.refreshQuota();
    }

    // App Server owns Codex history. Local providers also need a saved
    // sidebar row and a transcript flush when their project is off screen.
    const workspace = current.workspacePath;
    if (runtime !== "codex" || (path && workspace && normalizedProjectPath(path) === normalizedProjectPath(workspace))) {
      if (known) {
        const updated = updatePreview(known, task?.messages ?? []);
        current.rememberThread(updated);
        if (workspace && threadBelongsToWorkspace(updated, workspace, current.projectBindings())) ui.onPreview(updated);
        if (runtime !== "codex") {
          const label = runtime === "claude" ? "Claude" : "Cursor";
          void ports.flushTranscript(threadId)
            .catch((error) => read().recordError(`${label} transcript save failed: ${String(error)}`));
        }
      } else if (runtime === "codex") {
        ui.onMissingThread();
      }
    }
    if (runtime !== "codex") notify(runtime, threadId, task, thread, folder);
    if (folder && (runtime === "cursor" || current.runtimeAvailable)) ui.refreshDiff(threadId, current.executionPathFor(threadId, folder));
    if (runtime === "claude") ui.refreshQuota();
  }

  return {
    update(next: TurnEffectsContext) { context = next; },
    onProviderTurnCompleted,
  };
}
