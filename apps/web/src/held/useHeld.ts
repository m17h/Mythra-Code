// What the user's choice about a held message does: one press, one of the engine's own commands, at
// the revision on screen (lifecycle.md §2 T4 and T25–T27, §4.2). A thread that moved on since is
// refused, with the reason.
import type { EntityOf, MythraClient } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useRef, useState } from "react";
import { describe } from "../composer/submit.ts";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import type { HeldChoice } from "./held.ts";

type Thread = EntityOf<"thread">;
type Turn = EntityOf<"turn">;

/** A thread and its active turn, as far as the open topics say. */
export function useHeldThread(threadId: string | undefined) {
  const thread = useSelector((s) => (threadId ? s.entities.thread.get(threadId) : undefined));
  const turn = useSelector((s) =>
    thread?.activeTurnId ? s.entities.turn.get(thread.activeTurnId) : undefined,
  );
  return { thread, turn };
}

async function send(
  client: MythraClient,
  choice: HeldChoice,
  thread: Thread,
  turn: Turn | undefined,
) {
  const threadId = thread.id as ThreadId;
  const at = { expectRev: thread.rev };
  if (choice === "send" || choice === "goOn") {
    return client.call("thread.releaseHold", { threadId }, at);
  }
  if (!turn) throw new Error("No message waits here any more.");
  const turnId = turn.id;
  if (choice === "drop" && turn.status !== "unresolved") {
    return client.call("turn.stop", { threadId, turnId });
  }
  const decision =
    choice === "again" ? "retry" : choice === "arrived" ? "markDelivered" : "discard";
  return client.call("turn.resolve", { turnId, decision }, at);
}

export function useHeldAnswer(thread: Thread, turn: Turn | undefined, live: boolean) {
  const client = useClient();
  const canSend = useCanCall("turn.resolve");
  const canStop = useCanCall("turn.stop");
  const [last, setLast] = useState<{ choice: HeldChoice; rev: number; error?: string }>();
  const lock = useRef(false);
  // Answered: until the engine says what became of it, nothing here takes another press.
  const busy = last && last.error === undefined && last.rev === thread.rev ? last.choice : null;
  const allowed = live && canSend && canStop;

  async function answer(choice: HeldChoice) {
    if (!allowed || busy || lock.current) return;
    lock.current = true;
    const { rev } = thread;
    setLast({ choice, rev });
    try {
      await send(client, choice, thread, turn);
    } catch (err) {
      setLast({ choice, rev, error: describe(err) });
    } finally {
      lock.current = false;
    }
  }

  return { answer, busy, disabled: !allowed || busy !== null, error: last?.error };
}
