// What the Inbox reads besides the Desk: the threads of entries that need you (for the request
// itself, the agent's name and the revision held results are delivered at), kept open only while
// those entries are on screen.
import type { EntityOf } from "@mythra/client";
import { attemptTitle, type ProviderId, type ThreadId } from "@mythra/protocol";
import { useEffect, useMemo, useRef } from "react";
import { agentName } from "../composer/binding.ts";
import { useModels } from "../composer/useModels.ts";
import { useCanCall, useCommand } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { bumpThreads } from "../frame/clock.ts";
import { callFailure } from "../settings/data.ts";
import { useToast } from "../ui/Toast.tsx";
import type { CardKeys } from "./RequestCard.tsx";

/** Opens the thread topic of each id (shared with any other view that has it open). */
export function useThreadTopics(threadIds: readonly string[]) {
  const client = useClient();
  const key = [...new Set(threadIds)].sort().join(",");
  useEffect(() => {
    if (!key) return;
    const subs = key.split(",").map((threadId) => client.subscribe("thread", { threadId }));
    return () => {
      for (const s of subs) s.unsubscribe();
    };
  }, [client, key]);
}

/** "Opus 5.5" for each open thread's model, by thread id; absent until the engine says. */
export function useAgentNames(threadIds: readonly string[]): ReadonlyMap<string, string> {
  const threads = useSelector((s) => s.entities.thread);
  const providers = useMemo(() => {
    const ids = new Set<string>();
    for (const id of threadIds) {
      const p = threads.get(id)?.binding.provider;
      if (p) ids.add(p);
    }
    return [...ids].sort() as ProviderId[];
  }, [threads, threadIds]);
  const models = useModels(providers);
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const id of threadIds) {
      const b = threads.get(id)?.binding;
      if (b) names.set(id, agentName(models.get(b.provider), b.model));
    }
    return names;
  }, [threads, threadIds, models]);
}

export interface HeldActions {
  /** The thread's revision is known and both commands may run. */
  ready: (threadId: string) => boolean;
  deliver: (threadId: string) => void;
  dismiss: (threadId: string) => void;
  /** The same two from the keyboard, with the keys that answer a request. Null while not ready. */
  keys: (threadId: string) => CardKeys | null;
  error: string | undefined;
}

/**
 * A `childResultsHeld` entry's Deliver and Dismiss (`child.deliverHeld` / `child.dismissHeld`), at
 * the thread's revision from its open topic. One press, one command; a refusal shows its reason.
 */
export function useHeldActions(): HeldActions {
  const threads = useSelector((s) => s.entities.thread);
  const deliver = useCommand("child.deliverHeld");
  const dismiss = useCommand("child.dismissHeld");
  const act = (cmd: typeof deliver | typeof dismiss, threadId: string) => {
    const rev = threads.get(threadId)?.rev;
    if (rev === undefined) return;
    void cmd.run({ parentThreadId: threadId as ThreadId }, { expectRev: rev });
  };
  const ready = (id: string) =>
    threads.get(id) !== undefined && !deliver.disabled && !dismiss.disabled;
  return {
    ready,
    deliver: (id) => act(deliver, id),
    dismiss: (id) => act(dismiss, id),
    keys: (id) =>
      ready(id)
        ? {
            id: `held:${id}`,
            about: "its sub-agents' results",
            allow: { label: "Deliver", run: () => act(deliver, id) },
            deny: { label: "Dismiss", run: () => act(dismiss, id) },
          }
        : null,
    error: deliver.error ?? dismiss.error,
  };
}

/**
 * Archives a thread at the revision on screen, with Undo. Resolves to why it wasn't, or nothing. One
 * press, one command: a second one while it's on its way does nothing.
 */
export function useArchive() {
  const client = useClient();
  const allowed = useCanCall("thread.archive");
  const toast = useToast();
  const busy = useRef(false);
  const run = async (thread: EntityOf<"thread">): Promise<string | undefined> => {
    if (busy.current) return;
    busy.current = true;
    const threadId = thread.id as ThreadId;
    const title = attemptTitle(thread);
    try {
      await client.call("thread.archive", { threadId, archived: true }, { expectRev: thread.rev });
      bumpThreads();
      toast({
        text: `Archived “${title}”`,
        action: {
          label: "Undo",
          run: () =>
            void client
              .call("thread.archive", { threadId, archived: false })
              .then(bumpThreads, (err) =>
                toast({ text: `“${title}” is still archived. ${callFailure(err)}` }),
              ),
        },
      });
      return;
    } catch (err) {
      return `Not archived. ${callFailure(err)}`;
    } finally {
      busy.current = false;
    }
  };
  return { allowed, run };
}
