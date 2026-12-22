import type { MythraClient } from "@mythra/client";
import type { BlobRef, FeedbackPassage, ThreadId } from "@mythra/protocol";
import { useEffect, useSyncExternalStore } from "react";
import { useCanCall } from "./commands.ts";
import { useClient, useSelector, useThreadStatus } from "./hooks.ts";

interface Edit {
  text: string;
  attachments: BlobRef[];
  feedback: FeedbackPassage[];
  savedRevision?: number;
  error?: string;
  /** Typed while the engine was away; saved once it's back (last writer wins). */
  unsent?: boolean;
}

// Only local, in-flight edits live here. A single writer per thread survives
// navigation and coalesces typing while a save waits for its receipt.
class Edits {
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<ThreadId, Edit>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get(id: ThreadId) {
    return this.pending.get(id);
  }

  update(id: ThreadId, edit?: Edit) {
    if (edit) this.pending.set(id, edit);
    else this.pending.delete(id);
    for (const listener of this.listeners) listener();
  }

  async save(client: MythraClient, threadId: ThreadId, edit: Edit) {
    const previous = this.get(threadId);
    this.update(threadId, edit);
    // A save is already in flight: it picks up the newest edit when it returns.
    if (previous && previous.savedRevision === undefined && !previous.error && !previous.unsent)
      return;
    let current = edit;
    for (;;) {
      try {
        const { result } = await client.call("draft.set", {
          threadId,
          text: current.text,
          attachments: current.attachments,
          ...(current.feedback.length ? { feedback: current.feedback } : {}),
        });
        const latest = this.get(threadId);
        if (!latest) return;
        if (latest !== current) {
          current = latest;
          continue;
        }
        // A command receipt can arrive before the corresponding upsert.
        const echoed = client.store.getSnapshot().entities.draft.get(threadId);
        this.update(
          threadId,
          echoed && echoed.draftRev >= result.draftRev
            ? undefined
            : { ...current, savedRevision: result.draftRev },
        );
        return;
      } catch (error) {
        this.update(threadId, { ...(this.get(threadId) ?? current), error: String(error) });
        return;
      }
    }
  }
}

const writers = new WeakMap<MythraClient, Edits>();
function writer(client: MythraClient) {
  let edits = writers.get(client);
  if (!edits) {
    edits = new Edits();
    writers.set(client, edits);
  }
  return edits;
}

export function useDraft(threadId: ThreadId) {
  const client = useClient();
  const status = useThreadStatus(threadId);
  const canSave = useCanCall("draft.set") && status?.phase === "live";
  const draft = useSelector((s) => s.entities.draft.get(threadId));
  const edits = writer(client);
  const edit = useSyncExternalStore(edits.subscribe, () => edits.get(threadId));
  const echoed = edit?.savedRevision !== undefined && draft && draft.draftRev >= edit.savedRevision;
  useEffect(() => {
    if (echoed && edits.get(threadId) === edit) edits.update(threadId);
  }, [edits, threadId, edit, echoed]);

  const local = !echoed && edit ? edit : undefined;
  const text = local ? local.text : (draft?.text ?? "");
  const attachments = local ? local.attachments : (draft?.attachments ?? []);
  const feedback = local ? local.feedback : (draft?.feedback ?? []);

  // Nothing typed while the engine was away is lost: it's saved as soon as saving works again.
  useEffect(() => {
    if (canSave && edit?.unsent) void edits.save(client, threadId, { ...edit, unsent: false });
  }, [canSave, client, edits, threadId, edit]);

  function set(next: Partial<Pick<Edit, "text" | "attachments" | "feedback">>) {
    const value = { text, attachments, feedback, ...next };
    if (canSave) void edits.save(client, threadId, value);
    else edits.update(threadId, { ...value, unsent: true });
  }
  return {
    text,
    attachments,
    feedback,
    setText: (value: string) => set({ text: value }),
    set,
    canSave,
    saving: !!edit && !edit.error && !edit.unsent && edit.savedRevision === undefined,
    unsent: !!edit?.unsent,
    error: edit?.error,
  };
}
