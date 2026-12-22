// Requests: approvals, questions, child launches, Run control (lifecycle.md §5). Rows R1…R11.
import type {
  Request,
  RequestAnswer,
  RequestId,
  RequestKind,
  TurnId,
  TurnStatus,
} from "@mythra/protocol";
import { type CommonEffect, ok, reject, type Step } from "./types.ts";

export type ExpiredReason = NonNullable<Request["expiredReason"]>;
export type Claim = NonNullable<Request["claim"]>;

export interface RequestState {
  readonly id: RequestId;
  readonly turnId: TurnId;
  readonly kind: RequestKind;
  readonly runtimeGeneration: number;
  readonly rev: number;
  readonly state: Request["state"];
  readonly claim?: Claim;
  readonly expiredReason?: ExpiredReason;
}

export interface OpenRequestInput {
  readonly id: RequestId;
  readonly turnId: TurnId;
  readonly runtimeGeneration: number;
  /** null = a provider request of a kind Mythra does not know (R2). */
  readonly kind: RequestKind | null;
  readonly turnStatus: TurnStatus;
  /** R9: a sub-agent's request, which goes to its parent agent (decisions/0006). */
  readonly routed?: boolean;
}

export type RequestEvent =
  /** R3/R4: one compare-and-set inside the command's transaction. */
  | {
      readonly type: "answer";
      readonly expectRev: number;
      readonly currentGeneration: number;
      readonly by: string;
      readonly at: string;
      readonly answer: RequestAnswer;
    }
  /** R5 (or R8 when claimed): the owning turn reached a terminal state. */
  | { readonly type: "turnEnded" }
  | { readonly type: "providerWithdrew" }
  | { readonly type: "runtimeChanged" }
  | { readonly type: "respondSucceeded" }
  /** R7: the respond RPC failed or the session is gone. Never retried. */
  | { readonly type: "respondFailed" }
  /**
   * §10.4. `launchWaits`: a paid launch still waits for this approval, which the engine asked for
   * and answers itself, so it outlives the provider sessions.
   */
  | { readonly type: "engineRecovered"; readonly launchWaits?: boolean };

export type RequestEffect =
  | CommonEffect
  | { readonly type: "flushText" }
  | { readonly type: "notify" }
  /** R9: deliver it to the parent agent instead of the Desk and a notification. */
  | { readonly type: "routeToParent" }
  | { readonly type: "denyToProvider" }
  | { readonly type: "showItem" }
  | { readonly type: "respondToProvider"; readonly answer: RequestAnswer }
  /** `childLaunch` / `runControl`: answered by the engine itself (C2/S3). */
  | {
      readonly type: "applyEngineAnswer";
      readonly kind: RequestKind;
      readonly answer: RequestAnswer;
    }
  | { readonly type: "showUndeliveredNotice" };

type RequestStep = Step<RequestState, RequestEffect>;
const M = "request";
const ENGINE_ANSWERED: readonly RequestKind[] = ["childLaunch", "runControl"];

/** R1 / R2. */
export function openRequest(input: OpenRequestInput): RequestStep {
  const base = {
    id: input.id,
    turnId: input.turnId,
    runtimeGeneration: input.runtimeGeneration,
    rev: 0,
  };
  if (input.kind === null) {
    // R2 / I-R4: fail closed, and show it.
    return ok({ ...base, kind: "approval", state: "expired", expiredReason: "unsupportedDenied" }, [
      { type: "denyToProvider" },
      { type: "showItem" },
    ]);
  }
  if (input.turnStatus !== "running" && input.turnStatus !== "stopping") {
    return reject(M, "—", "open", "guardFailed", `turn is ${input.turnStatus}`);
  }
  if (input.routed) {
    return ok({ ...base, kind: input.kind, state: "open" }, [
      { type: "flushText" },
      { type: "routeToParent" },
    ]); // R9
  }
  return ok({ ...base, kind: input.kind, state: "open" }, [
    { type: "flushText" },
    { type: "addDeskEntry", kind: "request" },
    { type: "notify" },
  ]);
}

export function reduceRequest(s: RequestState, e: RequestEvent): RequestStep {
  const bad = (): RequestStep => reject(M, s.state, e.type);
  switch (e.type) {
    case "answer": {
      if (s.state === "expired" || s.state === "undelivered") {
        return reject(M, s.state, e.type, "REQUEST_EXPIRED"); // R4
      }
      if (s.state !== "open") {
        const c = s.claim;
        return reject(M, s.state, e.type, "REQUEST_ALREADY_CLAIMED", c && `${c.by}@${c.at}`); // R4
      }
      if (e.currentGeneration !== s.runtimeGeneration) {
        return reject(M, s.state, e.type, "REQUEST_EXPIRED", "runtime generation changed"); // I-R3
      }
      if (e.expectRev !== s.rev) return reject(M, s.state, e.type, "REVISION_CONFLICT");
      const claimed: RequestState = {
        ...s,
        state: "claimed",
        claim: { by: e.by, at: e.at, answer: e.answer },
      };
      if (ENGINE_ANSWERED.includes(s.kind)) {
        return ok({ ...claimed, state: "answered" }, [
          { type: "removeDeskEntry", kind: "request" },
          { type: "applyEngineAnswer", kind: s.kind, answer: e.answer },
        ]); // R3 + R6 in one transaction
      }
      return ok(claimed, [
        { type: "removeDeskEntry", kind: "request" },
        { type: "respondToProvider", answer: e.answer },
      ]); // R3
    }

    case "turnEnded":
      if (s.state === "open") return expire(s, "turnEnded"); // R5
      if (s.state === "claimed") return ok({ ...s, state: "undelivered" }); // R8
      return ok(s);

    case "providerWithdrew":
      return s.state === "open" ? expire(s, "providerWithdrew") : ok(s); // R5
    case "runtimeChanged":
      return s.state === "open" ? expire(s, "runtimeChanged") : ok(s); // R5

    case "respondSucceeded":
      return s.state === "claimed" ? ok({ ...s, state: "answered" }) : bad(); // R6
    case "respondFailed":
      return s.state === "claimed"
        ? ok({ ...s, state: "undelivered" }, [{ type: "showUndeliveredNotice" }])
        : bad(); // R7

    case "engineRecovered":
      if (s.state === "open") return e.launchWaits ? ok(s) : expire(s, "runtimeChanged");
      if (s.state === "claimed") return ok({ ...s, state: "undelivered" });
      return ok(s);
  }
}

function expire(s: RequestState, reason: ExpiredReason): RequestStep {
  return ok({ ...s, state: "expired", expiredReason: reason }, [
    { type: "removeDeskEntry", kind: "request" },
  ]);
}
