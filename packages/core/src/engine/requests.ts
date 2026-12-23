// Requests (lifecycle.md §5): a provider's approval or question becomes a Request row and a timeline
// item. `request.answer` is one compare-and-set inside the command's transaction, so two clients
// racing get one claim and one REQUEST_ALREADY_CLAIMED (I-R1). The answer reaches the provider
// after commit, exactly once; a failed respond is never retried (R7). A sub-agent's request goes to
// its parent agent instead of the user (decisions/0006, R9–R11): no Desk entry, no notification.
import type {
  Principal,
  Request,
  RequestAnswer,
  RequestId,
  RequestPrompt,
  Turn,
} from "@mythra/protocol";
import { answerRefusal } from "../delegation/access.ts";
import {
  openRequest,
  type RequestEffect,
  type RequestEvent,
  type RequestState,
  reduceRequest,
} from "../lifecycle/request.ts";
import { EngineError, fromRejection, notFound } from "./errors.ts";
import type { ActorIo } from "./io.ts";
import { loadRequest, loadTurn } from "./rows.ts";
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
  const kind = req ? req.prompt.kind : null;
  const lineage = step.thread.lineage;
  const parentThreadId = lineage.kind === "child" ? lineage.parentThreadId : null;
  const r = openRequest({
    id,
    turnId: turn.id,
    runtimeGeneration: turn.runtime.generation,
    kind,
    turnStatus: turn.status,
    routed: parentThreadId !== null,
  });
  if (!r.ok) return null;
  const prompt: RequestPrompt = req?.prompt ?? {
    kind: "approval",
    action: "other",
    title: `Denied a request Mythra doesn't support (${unsupportedMethod})`,
  };
  // R9: a sub-agent's request goes to its parent agent. R2's fail-closed deny needs no one.
  const routedTo =
    parentThreadId && r.effects.some((e) => e.type === "routeToParent")
      ? { kind: "parentAgent" as const, parentThreadId }
      : null;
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
      ...(routedTo ? { routedTo } : {}),
      createdAt: step.at,
    },
    r.state,
  );
  step.create("request", request);
  step.setRequest(request);
  step.addItem({ type: "request", turnId: turn.id, requestId: id });
  if (routedTo) {
    const childThreadId = step.thread.id;
    step.tx.afterCommit(() =>
      io.ports.features.delegation.childRequestOpened?.({ requestId: id, childThreadId }),
    );
  } else if (r.effects.some((e) => e.type === "notify")) {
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
  // R10: an agent answers only its own children's requests; anything else doesn't exist for it.
  const agentThread = principal.kind === "agent" ? principal.agent?.threadId : undefined;
  if (principal.kind === "agent") {
    if (!agentThread || request.routedTo?.parentThreadId !== agentThread) {
      throw notFound("request", requestId);
    }
    await checkParentAnswer(step, io, principal.agent?.turnId, request, answer);
  }
  if (request.state === "open") checkAnswer(request, answer);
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
  if (agentThread) {
    step.addItem({
      type: "notice",
      turnId: request.turnId,
      notice: "info",
      text: `The parent agent answered: ${summarize(answer)}${noteOf(answer)}`,
      // The UI draws this as "<parent> allowed <command>" from the request it names (M3.12).
      refs: [{ type: "request", id: request.id }],
    });
  }
  for (const e of r.effects) {
    if (e.type === "respondToProvider") {
      step.tx.afterCommit(() => io.respond(requestId, e.answer));
    } else if (e.type === "applyEngineAnswer") {
      const answered = e.answer;
      // `/mcp`'s waiting call reads it from the request, as with `mythra_ask` (delegation/run-gate.ts).
      if (e.kind === "runControl") step.tx.afterCommit(() => io.respond(requestId, answered));
      if (e.kind === "childLaunch") {
        step.tx.afterCommit(() =>
          io.ports.features.delegation.launchAnswered?.({ requestId, answer: answered }),
        );
      }
    }
  }
}

/**
 * R3's guard: the answer fits what was asked. One that doesn't would be claimed, refused by the
 * adapter, and leave the provider waiting on a request nobody can answer any more.
 */
function checkAnswer(r: Request, a: RequestAnswer): void {
  const p = r.prompt;
  const refuse = (why: string) => {
    throw new EngineError("INVALID_PARAMS", why);
  };
  if (a.kind !== p.kind) refuse(`this request takes an answer of kind ${p.kind}, not ${a.kind}`);
  if (a.kind === "approval" && !r.options.some((o) => o.id === a.optionId)) {
    refuse(`this request has no option ${a.optionId}`);
  }
  if (a.kind !== "question" || p.kind !== "question") return;
  for (const x of a.answers) {
    const q = p.questions.find((y) => y.id === x.questionId);
    if (!q) refuse(`this request has no question ${x.questionId}`);
    const unknown = x.optionIds.find((id) => !q?.options?.some((o) => o.id === id));
    if (unknown !== undefined) refuse(`question ${x.questionId} has no option ${unknown}`);
  }
}

/** R10: from the parent's running turn, and within its access (decisions/0006 §3). */
async function checkParentAnswer(
  step: ThreadStep,
  io: ActorIo,
  turnId: string | undefined,
  request: Request,
  answer: RequestAnswer,
): Promise<void> {
  const run = turnId ? await loadTurn(io.store, turnId) : null;
  if (run?.threadId !== request.routedTo?.parentThreadId || run?.status !== "running") {
    throw new EngineError("FORBIDDEN", "only the parent agent's running turn can answer this");
  }
  const why = answerRefusal(
    run.binding.accessLevel,
    step.thread.binding.accessLevel,
    request,
    answer,
  );
  if (why) throw new EngineError("FORBIDDEN", why);
}

function noteOf(a: RequestAnswer): string {
  return a.kind === "approval" && a.feedback ? ` (“${a.feedback}”)` : "";
}

/**
 * R11 (fail closed): no parent agent can answer this routed request, so the engine denies it and
 * says why on the child. Claimed like any answer, delivered once, never retried.
 */
export function denyRoutedInStep(
  step: ThreadStep,
  io: ActorIo,
  request: Request,
  reason: string,
): boolean {
  const answer = denialOf(request, reason);
  if (!answer || request.state !== "open") return false;
  const r = reduceRequest(requestState(request), {
    type: "answer",
    expectRev: request.rev,
    currentGeneration: step.thread.providerSession?.runtimeGeneration ?? request.runtimeGeneration,
    by: "engine",
    at: step.at,
    answer,
  });
  if (!r.ok) return false;
  step.setRequest(mergeRequest(request, r.state));
  step.addItem({
    type: "notice",
    turnId: request.turnId,
    notice: "info",
    text: `Mythra denied this request: ${reason}`,
    refs: [{ type: "request", id: request.id }],
  });
  for (const e of r.effects) {
    if (e.type === "respondToProvider") step.tx.afterCommit(() => io.respond(request.id, e.answer));
  }
  return true;
}

/** A deny the provider understands: its own deny option, or every question declined with `reason`. */
function denialOf(request: Request, reason: string): RequestAnswer | null {
  const p = request.prompt;
  if (p.kind === "question") {
    const text = `No answer: ${reason}`;
    return {
      kind: "question",
      answers: p.questions.map((q) => ({ questionId: q.id, optionIds: [], text })),
    };
  }
  if (p.kind !== "approval") return null;
  const deny = request.options.find((o) => o.kind === "deny");
  return deny ? { kind: "approval", optionId: deny.id, feedback: reason } : null;
}
