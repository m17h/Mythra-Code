// T1: creating a turn inside a thread step, from a send, the queue (Q4) or a retry (T25).
import { createHash } from "node:crypto";
import type {
  Binding,
  ItemId,
  QueueEntryId,
  Turn,
  TurnId,
  TurnInput,
  TurnOrigin,
} from "@mythra/protocol";
import { createTurn } from "../lifecycle/turn.ts";
import { ATTACHMENT_OWNER, addUserMessage, holdAttachments } from "../visuals/attachments.ts";
import { fromRejection } from "./errors.ts";
import type { ActorIo } from "./io.ts";
import type { ThreadStep, ThreadView } from "./view.ts";

/** The reconciliation key when a provider gives no turn id (I-D4). */
export function inputDigest(input: TurnInput): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

/** §2.1 step 6: receipts and checks only for Git checkouts the turn can write. */
export function isGitCheckout(v: ThreadView): boolean {
  return v.project.kind === "git" && v.checkout !== null && v.checkout.kind !== "conversationOnly";
}

export interface NewTurn {
  input: TurnInput;
  origin: TurnOrigin;
  binding: Binding;
  queueEntryId?: QueueEntryId;
  retryOf?: TurnId;
  /** The user item's id, when the caller needs it first (a task's request item). */
  itemId?: ItemId;
}

export function createTurnInStep(step: ThreadStep, io: ActorIo, n: NewTurn): Turn {
  const v = step.view;
  const id = step.env.next("TurnId");
  const generation = v.thread.providerSession?.runtimeGeneration ?? 0;
  const created = createTurn({
    id,
    threadId: v.thread.id,
    origin: n.origin,
    inputDigest: inputDigest(n.input),
    generation,
    isChild: v.thread.lineage.kind === "child",
    gitCheckout: isGitCheckout(v),
    thread: {
      open: v.thread.state === "open",
      hasActiveTurn: v.activeTurn !== null,
      hasHold: v.thread.hold !== null,
      queueLength: v.queue.length,
    },
    billing: n.binding.billing,
    // Budgets and the paid gate come with usage tracking; until then the gate is open.
    paidGateOpen: true,
  });
  if (!created.ok) throw fromRejection(created.rejection);
  const turn: Turn = {
    id,
    rev: 0,
    threadId: v.thread.id,
    seq: step.nextTurnSeq(),
    input: n.input,
    binding: n.binding,
    origin: n.origin,
    ...(n.retryOf === undefined ? {} : { retryOf: n.retryOf }),
    ...(n.queueEntryId === undefined ? {} : { queueEntryId: n.queueEntryId }),
    status: "queued",
    delivery: "notSent",
    stopRequested: false,
    runtime: { generation },
    createdAt: step.at,
  };
  step.create("turn", turn);
  step.setTurn(turn);
  holdAttachments(step.tx, { type: ATTACHMENT_OWNER.turn, id }, n.input.attachments, step.at);
  addUserMessage(
    step,
    { turnId: id, text: n.input.text, attachments: n.input.attachments ?? [], origin: n.origin },
    n.itemId,
  );
  step.tx.afterCommit(() => io.kick());
  return turn;
}
