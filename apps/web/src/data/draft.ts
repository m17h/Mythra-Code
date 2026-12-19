import type { MythraClient } from "@mythra/client";
import type { BlobRef, ThreadId } from "@mythra/protocol";
import { useEffect, useSyncExternalStore } from "react";
import { useCanCall } from "./commands.ts";
import { useClient, useSelector, useThreadStatus } from "./hooks.ts";

interface Edit {
  text: string;
  attachments: BlobRef[];
  savedRevision?: number;
  error?: string;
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
    if (previous && previous.savedRevision === undefined && !previous.error) return;
    let current = edit;
    for (;;) {
      try {
        const { result } = await client.call("draft.set", {
          threadId,
          text: current.text,
          attachments: current.attachments,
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

  function setText(text: string) {
    if (canSave)
      void edits.save(client, threadId, {
        text,
        attachments: draft?.attachments ?? edit?.attachments ?? [],
      });
  }
  return {
    text: !echoed && edit ? edit.text : (draft?.text ?? ""),
    setText,
    canSave,
    saving: !!edit && !edit.error && edit.savedRevision === undefined,
    error: edit?.error,
  };
}
