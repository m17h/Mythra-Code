// What the Inbox reads besides the Desk: the threads of entries that need you (for the request
// itself and the revision held results are delivered at), kept open only while
// those entries are on screen.
import { CallError, type EntityOf } from "@mythra/client";
import { attemptTitle, type ThreadId } from "@mythra/protocol";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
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
 * Archives a thread at the revision on screen, with Undo, and leaves it for New thread if it's the one
 * on screen. Resolves to why it wasn't, or nothing. One press, one command: a second one while it's on
 * its way does nothing.
 */
export function useArchive() {
  const client = useClient();
  const allowed = useCanCall("thread.archive");
  const toast = useToast();
  const router = useRouter();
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
            void client.call("thread.archive", { threadId, archived: false }).then(
              () => bumpThreads(),
              (err) => toast({ text: `“${title}” is still archived. ${callFailure(err)}` }),
            ),
        },
      });
      const { pathname } = router.state.location;
      if (pathname.split("/").includes(threadId)) void router.navigate({ to: "/new" });
      return;
    } catch (err) {
      // The engine archives nothing while something still runs in it.
      if (err instanceof CallError && err.code === "INVALID_STATE") {
        const state = (err.details as { state?: unknown } | null | undefined)?.state;
        if (state === "terminalOpen") return "Not archived. Close its terminal first.";
        if (state === "runLive") return "Not archived. Stop its Run first.";
        return "Not archived. Stop its agent first.";
      }
      return `Not archived. ${callFailure(err)}`;
    } finally {
      busy.current = false;
    }
  };
  return { allowed, run };
}
