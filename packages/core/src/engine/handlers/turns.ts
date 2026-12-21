// Turn, queue and request commands. Each runs as one step of the thread's actor, so it sees the
// thread exactly as the provider events before it left it.
import type {
  BindingInput,
  Principal,
  QueueEntryId,
  RequestAnswer,
  RequestId,
  TurnId,
  TurnInput,
} from "@mythra/protocol";
import { addUserMessage, requireImages, verifyInput } from "../../visuals/attachments.ts";
import { bindingInput, mergeBindingInput, refuseAccountMove, resolveBinding } from "../binding.ts";
import { checkRev, invalidState, unsupported } from "../errors.ts";
import {
  enqueueInStep,
  type QueueAction,
  queueCommand,
  reachedBudget,
  steerQueuedInStep,
} from "../queue.ts";
import { answerInStep } from "../requests.ts";
import { createTurnInStep } from "../turn-create.ts";
import { turnEvent } from "../turns.ts";
import { type HandlerCtx, type HandlerTable, onOwner, onThread } from "./context.ts";
import { firstMessageTitle } from "./threads.ts";

function queueHandler(action: (a: Record<string, unknown>) => QueueAction) {
  return (ctx: HandlerCtx, a: { queueEntryId: QueueEntryId } & Record<string, unknown>) =>
    onOwner(ctx, "queue_entries", a.queueEntryId, "queue entry", (s, actor) =>
      queueCommand(s, actor, a.queueEntryId, ctx.expectRev ?? -1, action(a)),
    );
}

export const turnHandlers: HandlerTable = {
  /**
   * Idle → a turn (T1); busy, held or with a queue → a queue entry (Q1); idle but over a reached
   * API-key budget → a held entry (Q1b).
   */
  "turn.send": async (
    ctx,
    args: { threadId: string; input: TurnInput; binding?: Partial<BindingInput> },
  ) => {
    const a = { ...args, input: await verifyInput(ctx.core.ports.blobs, args.input) };
    return onThread(ctx, a.threadId, (s, actor) => {
      checkRev(s.thread.rev, ctx.expectRev);
      if (s.thread.state !== "open") throw invalidState(s.thread.state, "the thread isn't open");
      if (s.view.checkout?.removedAt) {
        throw invalidState("checkoutRemoved", "this thread's worktree was removed");
      }
      let binding = s.thread.binding;
      if (a.binding) {
        const input = mergeBindingInput(binding, a.binding);
        refuseAccountMove(s.thread, input);
        binding = resolveBinding(ctx.core.ports.providers, input, s.view.checkout);
        s.view.thread = { ...s.thread, binding };
      } else {
        // Re-captured now: the auth source or checkout may have changed since the thread's last send.
        binding = resolveBinding(ctx.core.ports.providers, bindingInput(binding), s.view.checkout);
      }
      requireImages(ctx.core.ports, binding.provider, a.input);
      // A thread made without a message takes its first message's title now (M3.22).
      const first = s.thread.titleSource === "placeholder" ? firstMessageTitle(a.input.text) : null;
      if (first) s.view.thread = { ...s.view.thread, title: first, titleSource: "firstMessage" };
      const v = s.view;
      const reached = reachedBudget(ctx.core.ports, binding, s.thread.id);
      if (v.activeTurn || v.thread.hold || v.queue.length > 0 || reached !== null) {
        const entry = enqueueInStep(s, a.input, binding, reached);
        s.tx.result = { queueEntryId: entry.id };
        return;
      }
      const turn = createTurnInStep(s, actor, { input: a.input, origin: "user", binding });
      s.tx.result = { turnId: turn.id };
    });
  },

  "turn.steer": async (ctx, args: { threadId: string; turnId: TurnId; input: TurnInput }) => {
    const a = { ...args, input: await verifyInput(ctx.core.ports.blobs, args.input) };
    return onThread(ctx, a.threadId, (s, actor) => {
      const t = s.view.activeTurn;
      if (!t || t.id !== a.turnId || t.status !== "running") {
        throw invalidState(t?.status ?? "idle", "only a running turn can be steered");
      }
      const info = ctx.core.ports.providers.info(t.binding.provider);
      if (!info?.capabilities.steer) throw unsupported("steering this provider");
      requireImages(ctx.core.ports, t.binding.provider, a.input);
      const { text, attachments = [] } = a.input;
      addUserMessage(s, { turnId: t.id, text, attachments, origin: "user" });
      s.tx.afterCommit(() => actor.steer(a.input));
    });
  },

  /** T4/T7/T8/T14: `latched` when the turn was still starting with the input in flight. */
  "turn.stop": (ctx, a: { threadId: string; turnId?: TurnId }) =>
    onThread(ctx, a.threadId, async (s, actor) => {
      const t = s.view.activeTurn;
      if (!t || (a.turnId !== undefined && t.id !== a.turnId)) {
        throw invalidState("idle", "there is no such running turn to stop");
      }
      const latched = t.status === "starting" && t.delivery === "inFlight";
      await turnEvent(s, actor, t, { type: "stop", by: "user" }, { strict: true });
      s.tx.result = { latched };
    }),

  /** T25–T27: only for an unresolved turn; nothing is resent unless the user picks retry. */
  "turn.resolve": (ctx, a: { turnId: TurnId; decision: "retry" | "markDelivered" | "discard" }) =>
    onOwner(ctx, "turns", a.turnId, "turn", async (s, actor) => {
      checkRev(s.thread.rev, ctx.expectRev);
      const t = s.view.activeTurn;
      if (!t || t.id !== a.turnId) throw invalidState("terminal", "the turn isn't unresolved");
      s.tx.result = {};
      await turnEvent(s, actor, t, { type: "resolve", choice: a.decision }, { strict: true });
    }),

  "queue.edit": async (ctx, args: { queueEntryId: QueueEntryId; input: TurnInput }) => {
    const input = await verifyInput(ctx.core.ports.blobs, args.input);
    return queueHandler(() => ({ type: "edit", input }))(ctx, args);
  },
  /** Q13/Q17: "Send now", claimed once (see `steerQueuedInStep`). */
  "queue.steer": (ctx, a: { queueEntryId: QueueEntryId }) =>
    onOwner(ctx, "queue_entries", a.queueEntryId, "queue entry", (s, actor) => {
      s.tx.result = steerQueuedInStep(s, actor, a.queueEntryId, ctx.expectRev ?? -1);
    }),
  "queue.move": queueHandler((a) => ({ type: "move", toIndex: a.toIndex as number })),
  "queue.remove": queueHandler(() => ({ type: "remove" })),
  "queue.release": queueHandler(() => ({ type: "release" })),
  "limits.allowOnce": queueHandler(() => ({ type: "allowOnce" })),

  /** R3: one claim; a second answer gets REQUEST_ALREADY_CLAIMED with the winning claim. */
  "request.answer": (ctx, a: { requestId: RequestId; answer: RequestAnswer }) =>
    onOwner(ctx, "requests", a.requestId, "request", (s, actor) =>
      answerInStep(
        s,
        actor,
        ctx.cmd.principal as Principal,
        a.requestId,
        ctx.expectRev ?? -1,
        a.answer,
      ),
    ),
};
