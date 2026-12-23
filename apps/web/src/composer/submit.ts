// The one place the composer turns a gesture into a command (protocol.md §4.1, lifecycle.md §2, §4).
// Each gesture sends at most one command, once: a second Enter while the first is in flight does
// nothing, and nothing here retries. A reply lost to a dropped connection is recovered by
// @mythra/client with the same command id, so the engine answers from its receipt.
import { CallError, type MythraClient } from "@mythra/client";
import type { BlobRef, FeedbackPassage, TurnInput } from "@mythra/protocol";
import { samePassage } from "../feedback/passage.ts";
import { noteSent } from "../timeline/sent.ts";

export interface Sent {
  text: string;
  attachments: readonly BlobRef[];
  /** Passages of the agent's replies the text is about. */
  feedback?: readonly FeedbackPassage[];
}

export function describe(err: unknown): string {
  if (err instanceof CallError) {
    switch (err.code) {
      case "REVISION_CONFLICT":
        return "It changed while you were looking. Check it and try again.";
      case "INVALID_STATE":
        return `That isn't possible right now: ${err.message}`;
      case "ENGINE_DRAINING":
        return "The engine is stopping. Nothing was sent.";
      default:
        return err.message || err.code;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

export function toInput({ text, attachments, feedback }: Sent): TurnInput {
  return {
    text: text.trim(),
    ...(attachments.length ? { attachments: [...attachments] } : {}),
    ...(feedback?.length ? { feedback: [...feedback] } : {}),
  };
}

/** Passages alone are nothing to send yet: the agent needs to hear what you think of them. */
export function isEmpty({ text, attachments }: Sent) {
  return !text.trim() && attachments.length === 0;
}

export function sameDraft(a: Sent, b: Sent) {
  const [x, y] = [a.feedback ?? [], b.feedback ?? []];
  return (
    x.length === y.length &&
    x.every((p, i) => samePassage(p, y[i] as FeedbackPassage)) &&
    a.text === b.text &&
    a.attachments.length === b.attachments.length &&
    a.attachments.every((x, i) => x.digest === b.attachments[i]?.digest)
  );
}

/**
 * A single-flight lock shared by every way the composer sends (Enter, Ctrl+Enter, Send now), so
 * two fast key presses can't both reach the engine.
 */
export class Gate {
  private busy = false;
  get held() {
    return this.busy;
  }
  async run<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (this.busy) return;
    this.busy = true;
    try {
      return await work();
    } finally {
      this.busy = false;
    }
  }
}

export type SendKind = "turn" | "queued" | "steered";

/** Sends a message: steered into the running turn, or `turn.send` (the engine starts or queues it). */
export async function sendMessage(
  client: Pick<MythraClient, "call">,
  threadId: string,
  input: TurnInput,
  steerTurnId: string | undefined,
): Promise<SendKind> {
  if (steerTurnId) {
    await client.call("turn.steer", { threadId, turnId: steerTurnId, input });
    noteSent(threadId);
    return "steered";
  }
  const { result } = await client.call("turn.send", { threadId, input });
  // A queued one shows at the composer, and the conversation stays where it is.
  if ("queueEntryId" in result) return "queued";
  noteSent(threadId);
  return "turn";
}
