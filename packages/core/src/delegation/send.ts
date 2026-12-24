// What `mythra_thread_send` does the same way to a sub-agent and to a launched thread: the access
// check, then steer or queue while it runs, or start a turn while it's idle.
import type { Thread, ThreadId, Turn } from "@mythra/protocol";
import type { ThreadSendArgs, ThreadSendOutcome } from "@mythra/protocol/mcp";
import { freshBinding } from "../engine/binding.ts";
import { enqueueInStep } from "../engine/queue.ts";
import { createTurnInStep } from "../engine/turn-create.ts";
import type { ThreadStep } from "../engine/view.ts";
import { accessRank } from "./access.ts";
import { type AgentCaller, type DelegationCtx, ToolError } from "./context.ts";
import { claimSend, type SendClaim } from "./sends.ts";

/** What a send did. With `steer`, its message still has to go to the provider, once. */
export interface SendStep {
  out: ThreadSendOutcome;
  steer?: true;
}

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
  claim: SendClaim,
): Promise<SendStep> {
  const steer = (a.mode === "steer" || a.mode === "auto") && live.status === "running";
  if (steer && d.core.ports.providers.info(target.binding.provider)?.capabilities.steer) {
    const out = { threadId: target.id, runId: live.id, delivery: "steered" as const };
    await d.core.actor(target.id).step((s) => {
      s.addItem({
        type: "user",
        turnId: live.id,
        text: a.message,
        attachments: [],
        origin: "user",
      });
      claimSend(s.tx, claim, out, s.at);
    });
    return { out, steer: true };
  }
  if (a.mode === "steer") {
    throw new ToolError("invalid_state", "That thread can't be steered right now.");
  }
  return queueMessage(d, target.id, a.message, claim);
}

export async function queueMessage(
  d: DelegationCtx,
  threadId: ThreadId,
  text: string,
  claim: SendClaim,
): Promise<SendStep> {
  const r = await d.core.actor(threadId).step((s) => {
    const binding = freshBinding(d.core.ports.providers, s.thread, s.view.checkout);
    const q = enqueueInStep(s, { text }, binding);
    const out: ThreadSendOutcome = { threadId, runId: q.id, delivery: "queued" };
    claimSend(s.tx, claim, out, s.at);
    return out;
  });
  return { out: r.value };
}

/**
 * A turn on an idle thread, or null when it got busy meanwhile. `task` writes the sub-agent's new task
 * with it, in the same transaction, and returns its id.
 */
export async function startIfIdle(
  d: DelegationCtx,
  threadId: ThreadId,
  text: string,
  claim: SendClaim,
  task?: (s: ThreadStep) => string,
): Promise<SendStep | null> {
  const actor = d.core.actor(threadId);
  const r = await actor.step((s) => {
    if (s.view.activeTurn || s.thread.hold || s.view.queue.length > 0) return null;
    const turn = createTurnInStep(s, actor, {
      input: { text },
      origin: "delegated",
      binding: freshBinding(d.core.ports.providers, s.thread, s.view.checkout),
    });
    const taskId = task?.(s);
    const out: ThreadSendOutcome = {
      threadId,
      runId: turn.id,
      ...(taskId ? { taskId } : {}),
      delivery: "started",
    };
    claimSend(s.tx, claim, out, s.at);
    return out;
  });
  return r.value && { out: r.value };
}
