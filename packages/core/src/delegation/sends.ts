// The claim of each `mythra_thread_send` (`agent_sends`): what it did, written in the same transaction
// as the run it started, the message it queued or the steer it's about to make. A retried
// `clientRequestId` finds it and gets the first call's answer; nothing is sent again.
import type { ThreadSendArgs, ThreadSendOutcome } from "@mythra/protocol/mcp";
import { Tx } from "../engine/tx.ts";
import { canonicalJson, sha256Hex } from "../store/hash.ts";
import { insertRow, updateRows } from "../store/sql.ts";
import type { Store } from "../store/store.ts";
import { type AgentCaller, type DelegationCtx, ToolError } from "./context.ts";

export interface SendClaim {
  commandId: string;
  digest: string;
  callerThreadId: string;
}

export function sendClaim(c: AgentCaller, a: ThreadSendArgs, callId: string): SendClaim {
  return {
    commandId: sha256Hex(`send\0${c.threadId}\0${a.clientRequestId ?? callId}`),
    digest: sha256Hex(canonicalJson({ threadId: a.threadId, message: a.message })),
    callerThreadId: c.threadId,
  };
}

/** Records what the send does, in the transaction `tx` that does it. */
export function claimSend(tx: Tx, claim: SendClaim, out: ThreadSendOutcome, at: string): void {
  tx.write(
    insertRow("agent_sends", {
      command_id: claim.commandId,
      digest: claim.digest,
      caller_thread_id: claim.callerThreadId,
      thread_id: out.threadId,
      delivery: out.delivery,
      run_id: out.runId,
      task_id: out.taskId,
      created_at: at,
    }),
  );
}

/** What the first call with this `clientRequestId` did, or null when there was none. */
export async function priorSend(store: Store, claim: SendClaim): Promise<ThreadSendOutcome | null> {
  const r = await store.get<{
    digest: string;
    thread_id: string;
    delivery: ThreadSendOutcome["delivery"];
    run_id: string;
    task_id: string | null;
  }>("SELECT * FROM agent_sends WHERE command_id = ?", [claim.commandId]);
  if (!r) return null;
  if (r.digest !== claim.digest) {
    throw new ToolError("idempotency_conflict", "clientRequestId was used for another message.");
  }
  return {
    threadId: r.thread_id,
    runId: r.run_id,
    ...(r.task_id ? { taskId: r.task_id } : {}),
    delivery: r.delivery,
  };
}

/** The steers of claimed sends: each goes out once, and a retry waits for the same answer. */
export function createSteers(d: DelegationCtx) {
  const underWay = new Map<string, Promise<boolean>>();

  async function steer(id: string, out: ThreadSendOutcome, text: string): Promise<boolean> {
    try {
      const actor = d.core.actor(out.threadId as AgentCaller["threadId"]);
      const read = (await actor.runner.steerOutcome({ text })) === "accepted";
      const tx = new Tx();
      tx.write(updateRows("agent_sends", { steer_read: read }, { command_id: id }, 1));
      // It went out either way: a failed write must not make it look as if it didn't.
      await d.core.commit(tx).catch((err) => d.core.log("a steer's outcome wasn't stored", err));
      return read;
    } finally {
      underWay.delete(id);
    }
  }

  return {
    /** Provider I/O: one bounded write RPC, never retried. Not waited for here (the lane goes on). */
    begin(claim: SendClaim, out: ThreadSendOutcome, text: string): void {
      underWay.set(claim.commandId, steer(claim.commandId, out, text));
    },
    /** Whether the agent took it. False also when that isn't known: the engine stopped meanwhile. */
    async read(claim: SendClaim): Promise<boolean> {
      const now = underWay.get(claim.commandId);
      if (now) return now;
      const r = await d.core.store.get<{ steer_read: number | null }>(
        "SELECT steer_read FROM agent_sends WHERE command_id = ?",
        [claim.commandId],
      );
      return r?.steer_read === 1;
    },
  };
}
