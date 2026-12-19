// Requests (lifecycle.md §5): a provider's approval or question becomes a Request row and a timeline
// item. `request.answer` is one compare-and-set inside the command's transaction, so two clients
// racing get one claim and one REQUEST_ALREADY_CLAIMED (I-R1). The answer reaches the provider
// after commit, exactly once; a failed respond is never retried (R7).
import type {
  Principal,
  Request,
  RequestAnswer,
  RequestId,
  RequestPrompt,
  Turn,
} from "@mythra/protocol";
import {
  openRequest,
  type RequestEffect,
  type RequestEvent,
  type RequestState,
  reduceRequest,
} from "../lifecycle/request.ts";
import { EngineError, fromRejection, notFound } from "./errors.ts";
import type { ActorIo } from "./io.ts";
import { loadRequest } from "./rows.ts";
import { clean } from "./support.ts";
import type { ThreadStep } from "./view.ts";

function requestState(r: Request): RequestState {
  return clean({
    id: r.id,
    turnId: r.turnId,
    kind: r.kind,
    runtimeGeneration: r.runtimeGeneration,
    rev: r.rev,
    state: r.state,
    claim: r.claim,
    expiredReason: r.expiredReason,
  });
}

function mergeRequest(r: Request, s: RequestState): Request {
  const { claim: _c, expiredReason: _e, ...rest } = r;
  return clean({
    ...rest,
    state: s.state,
    ...(s.claim === undefined ? {} : { claim: s.claim }),
    ...(s.expiredReason === undefined ? {} : { expiredReason: s.expiredReason }),
  });
}

export interface ProviderRequest {
  prompt: RequestPrompt;
  options: Request["options"];
}

/** R1 (or R2 when `req` is null: a kind Mythra doesn't know, already denied by the adapter). */
export function openRequestInStep(
  step: ThreadStep,
  io: ActorIo,
  turn: Turn,
  req: ProviderRequest | null,
  unsupportedMethod = "unknown",
): Request | null {
  const id = step.env.next("RequestId");
  const kind = req ? (req.prompt.kind === "question" ? "question" : "approval") : null;
  const r = openRequest({
    id,
    turnId: turn.id,
    runtimeGeneration: turn.runtime.generation,
    kind,
    turnStatus: turn.status,
  });
  if (!r.ok) return null;
  const prompt: RequestPrompt = req?.prompt ?? {
    kind: "approval",
    action: "other",
    title: `Denied a request Mythra doesn't support (${unsupportedMethod})`,
  };
  const request = mergeRequest(
    {
      id,
      rev: 0,
      threadId: turn.threadId,
      turnId: turn.id,
      runtimeGeneration: turn.runtime.generation,
      kind: r.state.kind,
      blocking: req !== null,
      state: r.state.state,
      prompt,
      options: req?.options ?? [],
      createdAt: step.at,
    },
    r.state,
  );
  step.create("request", request);
  step.setRequest(request);
  step.addItem({ type: "request", turnId: turn.id, requestId: id });
  if (r.effects.some((e) => e.type === "notify")) {
    const thread = step.thread;
    step.tx.afterCommit(() =>
      io.ports.notify.notify({
        kind: "request",
        threadId: thread.id,
        title: thread.title,
        body: prompt.kind === "question" ? "A question is waiting for you" : "Approval needed",
      }),
    );
  }
  return request;
}

/** Applies a request event; returns the reducer's effects (empty when it was refused). */
export function requestEvent(
  step: ThreadStep,
  request: Request,
  event: RequestEvent,
): readonly RequestEffect[] {
  const r = reduceRequest(requestState(request), event);
  if (!r.ok) return [];
  const next = mergeRequest(request, r.state);
  if (JSON.stringify(next) !== JSON.stringify(request)) step.setRequest(next);
  if (r.effects.some((e) => e.type === "showUndeliveredNotice")) {
    step.addItem({
      type: "notice",
      turnId: request.turnId,
      notice: "info",
      text: "Your answer could not be delivered: the provider no longer had this request.",
    });
  }
  return r.effects;
}

function summarize(a: RequestAnswer): string {
  switch (a.kind) {
    case "approval":
      return a.optionId;
    case "question":
      return a.answers.map((x) => x.text ?? x.optionIds.join(", ")).join("; ");
    case "childLaunch":
    case "runControl":
      return a.approve ? "approved" : "declined";
  }
}

/** R3/R4: claims the request for `principal`, or refuses with the claim that won. */
export async function answerInStep(
  step: ThreadStep,
  io: ActorIo,
  principal: Principal,
  requestId: RequestId,
  expectRev: number,
  answer: RequestAnswer,
): Promise<void> {
  const request =
    step.view.requests.find((r) => r.id === requestId) ?? (await loadRequest(io.store, requestId));
  if (!request || request.threadId !== step.thread.id) throw notFound("request", requestId);
  // Engine-answered requests (child launches) aren't tied to a provider session's generation.
  const engineAnswered = request.kind === "childLaunch";
  const r = reduceRequest(requestState(request), {
    type: "answer",
    expectRev,
    currentGeneration: engineAnswered
      ? request.runtimeGeneration
      : (step.thread.providerSession?.runtimeGeneration ?? request.runtimeGeneration),
    by: principal.id,
    at: step.at,
    answer,
  });
  if (!r.ok) {
    if (r.rejection.code === "REQUEST_ALREADY_CLAIMED" && request.claim) {
      const c = request.claim;
      throw new EngineError("REQUEST_ALREADY_CLAIMED", `already answered by ${c.by}`, {
        details: { claimedBy: c.by, at: c.at, answerSummary: summarize(c.answer) },
      });
    }
    throw fromRejection(r.rejection, request);
  }
  step.setRequest(mergeRequest(request, r.state));
  step.tx.result = { state: "claimed" };
  for (const e of r.effects) {
    if (e.type === "respondToProvider") {
      step.tx.afterCommit(() => io.respond(requestId, e.answer));
    } else if (e.type === "applyEngineAnswer") {
      const answered = e.answer;
      if (e.kind === "childLaunch") {
        step.tx.afterCommit(() =>
          io.ports.features.delegation.launchAnswered?.({ requestId, answer: answered }),
        );
      }
    }
  }
}
