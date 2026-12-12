import type { Thread } from "../../types";
import type { ChildAgentLink } from "../childAgents";
import { saveLocalTranscript } from "../localTranscriptPersistence";
import { useTaskStore } from "../taskStore";
import { isClaudeThread, isLocalSubscriptionThread } from "../threadProvider";
import { createTranscriptSaveScheduler } from "../transcriptSaveScheduler";
import { providerResume } from "./providerRecovery";

export interface TranscriptSavePorts {
  threadFor: (id: string) => Thread | undefined;
  isDeleted: (id: string) => boolean;
  childFor: (id: string) => ChildAgentLink | undefined;
  hydrateChild: (child: ChildAgentLink, isCurrent: () => boolean) => Promise<void>;
  cursorSessionFor: (id: string, child?: ChildAgentLink) => string | undefined;
  recordError: (message: string) => void;
}

/** One queue per workspace. The host supplies live metadata and child history.
 * The transcript and replay position are captured together after hydration. */
export function createTranscriptSaves(read: () => TranscriptSavePorts, write = saveLocalTranscript) {
  const earlySaves = new Map<string, string>();
  const taskFor = (id: string) => useTaskStore.getState().tasks[id];

  async function save(id: string, isCurrent: () => boolean) {
    if (read().isDeleted(id)) return false;
    const child = read().childFor(id);
    if (child && (child.provider === "claude" || child.provider === "cursor")) {
      // Background events can create a partial task before history arrives.
      // Cancellation must also invalidate a hydration already in flight.
      const ownsChild = () => {
        const current = read().childFor(id);
        return Boolean(isCurrent() && !read().isDeleted(id) && current && current.createdAt === child.createdAt
          && current.rootThreadId === child.rootThreadId && current.sessionId === child.sessionId
          && current.provider === child.provider);
      };
      await read().hydrateChild(child, ownsChild);
      if (!isCurrent()) return true;
      if (!ownsChild()) return false;
    }
    useTaskStore.getState().flushDeltas();
    const task = taskFor(id);
    const ports = read();
    const thread = ports.threadFor(id);
    if (!isCurrent()) return true;
    if (ports.isDeleted(id) || !task || !thread || !isLocalSubscriptionThread(thread)) return false;
    const provider = isClaudeThread(thread) ? "claude" : "cursor";
    await write(provider, {
      thread,
      messages: task.messages.map((message) => ({ ...message, streaming: false })),
      activities: task.activities,
      resume: providerResume(provider, id, task.activeTurnId),
      ...(provider === "cursor" ? { cursorSessionId: ports.cursorSessionFor(id, child) ?? "" } : {}),
    });
    return true;
  }

  const queue = createTranscriptSaveScheduler({
    save,
    dirty(id, dirty) {
      if (!dirty && taskFor(id)?.activeTurnId !== earlySaves.get(id)) earlySaves.delete(id);
      useTaskStore.getState().setTranscriptDirty(id, dirty);
    },
    onError: (reason) => read().recordError(`Transcript save failed: ${String(reason)}`),
  });

  function schedule(id: string) {
    queue.schedule(id);
    const task = taskFor(id);
    const turnId = task?.activeTurnId;
    if (!turnId || task.status !== "running" || task.pendingNativeActivationId || earlySaves.get(id) === turnId) return;
    earlySaves.set(id, turnId);
    // Intake stamps the event after the reducer returns. Save once that
    // position is known, then let subsequent deltas coalesce normally.
    queueMicrotask(() => {
      if (earlySaves.get(id) !== turnId) return;
      const thread = read().threadFor(id);
      if (taskFor(id)?.activeTurnId === turnId && isLocalSubscriptionThread(thread)) {
        try {
          if (providerResume(isClaudeThread(thread) ? "claude" : "cursor", id, turnId)) {
            queue.checkpoint(id);
            return;
          }
        } catch {
          // A failed history read blocks all writes. The scheduled save
          // reports the error through the normal retry path.
          return;
        }
      }
      earlySaves.delete(id);
    });
  }

  return {
    schedule,
    flush: queue.flush,
    flushAll: queue.flushAll,
    checkpoint: () => queue.checkpoint(),
    cancel(id: string) {
      earlySaves.delete(id);
      queue.cancel(id);
    },
  };
}
