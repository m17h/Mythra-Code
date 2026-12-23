// What `mythra_thread_send` does the same way to a sub-agent and to a launched thread: the access
// check, then steer or queue while it runs, or start a turn while it's idle.
import type { Thread, ThreadId, Turn, TurnId } from "@mythra/protocol";
import type { ThreadSendArgs, ThreadSendOutcome } from "@mythra/protocol/mcp";
import { freshBinding } from "../engine/binding.ts";
import { enqueueInStep } from "../engine/queue.ts";
import { createTurnInStep } from "../engine/turn-create.ts";
import { accessRank } from "./access.ts";
import { type AgentCaller, type DelegationCtx, ToolError } from "./context.ts";

export type SendStep = ThreadSendOutcome | { steer: { threadId: ThreadId; turnId: TurnId } };

/** Refused when Morgan raised the target above the caller. */
export function checkCeiling(target: Thread, c: AgentCaller): void {
  if (accessRank(target.binding.accessLevel) > accessRank(c.ceiling)) {
    throw new ToolError("outside_ceiling", "The user gave this thread more access than you have.");
  }
}

/** `live` is the target's running turn: steered when asked for and possible, else queued behind it. */
export async function sendToRunning(
  d: DelegationCtx,
  target: Thread,
  live: Turn,
  a: ThreadSendArgs,
): Promise<SendStep> {
  const steer = (a.mode === "steer" || a.mode === "auto") && live.status === "running";
  if (steer && d.core.ports.providers.info(target.binding.provider)?.capabilities.steer) {
    await d.core.actor(target.id).step((s) => {
      s.addItem({
        type: "user",
        turnId: live.id,
        text: a.message,
        attachments: [],
        origin: "user",
      });
    });
    return { steer: { threadId: target.id, turnId: live.id } };
  }
  if (a.mode === "steer") {
    throw new ToolError("invalid_state", "That thread can't be steered right now.");
  }
  return queueMessage(d, target.id, a.message);
}

export async function queueMessage(
  d: DelegationCtx,
  threadId: ThreadId,
  text: string,
): Promise<ThreadSendOutcome> {
  const q = await d.core
    .actor(threadId)
    .step((s) =>
      enqueueInStep(s, { text }, freshBinding(d.core.ports.providers, s.thread, s.view.checkout)),
    );
  return { threadId, runId: q.value.id, delivery: "queued" };
}

/** A turn on an idle thread, or null when it got busy meanwhile. */
export async function startIfIdle(
  d: DelegationCtx,
  threadId: ThreadId,
  text: string,
): Promise<Turn | null> {
  const actor = d.core.actor(threadId);
  const r = await actor.step((s) => {
    if (s.view.activeTurn || s.thread.hold || s.view.queue.length > 0) return null;
    return createTurnInStep(s, actor, {
      input: { text },
      origin: "delegated",
      binding: freshBinding(d.core.ports.providers, s.thread, s.view.checkout),
    });
  });
  return r.value;
}
