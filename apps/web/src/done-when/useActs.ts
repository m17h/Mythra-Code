// A criterion's commands on one attempt (protocol.md §5.4): one per press, at the revision on screen.
// A sign-off or an override names the files you looked at; when they've changed by the time it
// arrives, the engine refuses it, and nothing is sent again on its own.

import type { CallArgs } from "@mythra/client";
import { CallError, type MythraClient, selectThread } from "@mythra/client";
import type { CheckId, CriterionId, EvaluationId, ThreadId } from "@mythra/protocol";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../data/hooks.ts";
import { useToast } from "../ui/Toast.tsx";
import { type Act, type Criterion, plainly, type Standing } from "./model.ts";
import { askDoneWhen } from "./open.ts";

/** An engine refusal, or anything else that went wrong, in plain words. */
export const refusal = (err: unknown): string =>
  plainly(
    err instanceof CallError
      ? `${err.code} · ${err.message}`
      : err instanceof Error
        ? err.message
        : String(err),
  );

/** The files you looked at: the Receipt's while they're still those, else what's there now. */
export async function treeSeen(client: MythraClient, threadId: string): Promise<string> {
  const s = client.store.getSnapshot();
  const latest = selectThread(s, threadId)?.latestReceiptId;
  const receipt = latest ? s.entities.receipt.get(latest) : undefined;
  if (receipt?.freshness?.state === "current") return receipt.tree;
  const { tree } = await client.call("checkout.liveTree", { threadId: threadId as ThreadId });
  if (!tree) throw new Error("This attempt's files can't be read right now.");
  return tree;
}

export function useActs(threadId: string, s: Standing) {
  const client = useClient();
  const toast = useToast();
  const lock = useRef(false);
  const [pending, setPending] = useState<Act | null>(null);
  const [error, setError] = useState<string>();
  const c = s.criterion;
  // A refusal is about what the line showed then. Once that changes, it's old news.
  const about = [s.verdict?.id, s.verdict?.freshness.state, s.live, c.version].join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleared when the line's subject changes
  useEffect(() => setError(undefined), [about]);

  async function go(act: Act | null, send: () => Promise<unknown>) {
    if (lock.current) return;
    lock.current = true;
    setPending(act);
    setError(undefined);
    try {
      await send();
    } catch (err) {
      setError(refusal(err));
    } finally {
      lock.current = false;
      setPending(null);
    }
  }

  const criterionId = c.id as CriterionId;
  const thread = threadId as ThreadId;
  const checkId = c.checkId as CheckId;
  const at = { expectRev: c.rev };
  return {
    /** The button that's waiting for the engine. */
    pending,
    error,
    run: () =>
      go("run", () => client.call("checks.run", { threadId: thread, checkIds: [checkId] })),
    approve: () => go("approve", () => client.call("checks.reapprove", { checkId })),
    signOff: () =>
      go("signOff", async () => {
        const tree = await treeSeen(client, threadId);
        await client.call("criteria.signOff", { criterionId, threadId: thread, tree }, at);
      }),
    takeBack: (evaluationId: string) =>
      go(null, () =>
        client.call("criteria.revoke", { evaluationId: evaluationId as EvaluationId }, at),
      ),
    remove: () =>
      go(null, async () => {
        const again = pinOf(client, c);
        await client.call("criteria.remove", { criterionId }, at);
        toast({
          text: "Removed from Done when",
          action: {
            label: "Add it back",
            run: () =>
              // Refused: the dialog has it all, and says why when you press Add.
              void client.call("criteria.pin", again).catch(() => {
                const { kind, text, sourceItemId } = again;
                askDoneWhen({ threadId, kind: "add", draft: { kind, text, sourceItemId } });
              }),
          },
        });
      }),
  };
}

/** What pins a criterion again. A check made only for it goes with it, and is made anew. */
function pinOf(client: MythraClient, c: Criterion): CallArgs<"criteria.pin"> {
  const check = c.checkId && client.store.getSnapshot().entities.checkDefinition.get(c.checkId);
  return {
    taskId: c.taskId,
    kind: c.kind,
    text: c.text,
    ...(check && !check.taskId ? { checkId: check.id } : {}),
    ...(c.sourceItemId ? { sourceItemId: c.sourceItemId } : {}),
  } as CallArgs<"criteria.pin">;
}
