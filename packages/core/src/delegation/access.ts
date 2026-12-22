// The permission ceiling (subagents.md §5.2): a child's access never exceeds its parent's (I-C1).
import type { AccessLevel, Request, RequestAnswer } from "@mythra/protocol";

export const ACCESS_LADDER: readonly AccessLevel[] = ["readOnly", "ask", "autoEdit", "full"];

export const accessRank = (a: AccessLevel): number => ACCESS_LADDER.indexOf(a);

export type AccessResult =
  | { ok: true; access: AccessLevel }
  | {
      ok: false;
      code: "access_escalation_denied" | "access_unsupported";
      supported: AccessLevel[];
    };

/**
 * `requested` is `inherit` (or missing) or an explicit level. Inherit steps down to the broadest
 * supported level at or below the parent's. subagents.md §5.2 falls back to `ask` when there is
 * none, but that can exceed a read-only parent, so it is refused instead (I-C1 wins). An explicit
 * level above the parent's, or one the target doesn't support, is refused.
 */
export function resolveChildAccess(
  parent: AccessLevel,
  requested: AccessLevel | "inherit" | undefined,
  supported: readonly AccessLevel[],
): AccessResult {
  const list = ACCESS_LADDER.filter((a) => supported.includes(a));
  if (requested === undefined || requested === "inherit") {
    const below = list.filter((a) => accessRank(a) <= accessRank(parent));
    const access = below.at(-1);
    return access
      ? { ok: true, access }
      : { ok: false, code: "access_unsupported", supported: list };
  }
  if (accessRank(requested) > accessRank(parent)) {
    return { ok: false, code: "access_escalation_denied", supported: list };
  }
  if (!list.includes(requested)) return { ok: false, code: "access_unsupported", supported: list };
  return { ok: true, access: requested };
}

export type ApprovalAction =
  "command" | "fileChange" | "network" | "mcpTool" | "outsideCheckout" | "other";

/**
 * decisions/0006 §3: a parent agent answers its child's approval only within its own access.
 * Denying grants nothing, so it is always possible. Allowing needs a parent that may act at all
 * (not read-only), a child still within the parent's ceiling (Morgan may have raised it, F19),
 * full access for an action outside the checkout (no lower mode allows that), and at least
 * auto-edits for `allowForTask`, which waives the child's later asks of that kind. A parent in
 * "Ask first" may allow one request at a time (Morgan, 2026-12-19).
 */
export function parentMayAllow(
  parent: AccessLevel,
  child: AccessLevel,
  action: ApprovalAction,
  decision: "allow" | "allowForTask",
): { ok: true } | { ok: false; reason: string } {
  if (parent === "readOnly") {
    return { ok: false, reason: "Your access is read-only, so you can only deny." };
  }
  if (accessRank(child) > accessRank(parent)) {
    return { ok: false, reason: "The user gave this child more access than you have." };
  }
  if (action === "outsideCheckout" && parent !== "full") {
    return {
      ok: false,
      reason: "Only a parent with full access can allow work outside the checkout.",
    };
  }
  if (decision === "allowForTask" && accessRank(parent) < accessRank("autoEdit")) {
    return {
      ok: false,
      reason: "With Ask-first access, allow one request at a time (decision allow).",
    };
  }
  return { ok: true };
}

/**
 * Why a parent agent may not give `answer` to its child's request, or null when it may. Denying and
 * answering a question grant nothing; an option of unknown meaning is judged as the broadest allow.
 */
export function answerRefusal(
  parent: AccessLevel,
  child: AccessLevel,
  request: Pick<Request, "prompt" | "options">,
  answer: RequestAnswer,
): string | null {
  if (request.prompt.kind !== "approval" || answer.kind !== "approval") return null;
  const kind = request.options.find((o) => o.id === answer.optionId)?.kind;
  if (kind === "deny") return null;
  const decision = kind === "allow" ? "allow" : "allowForTask";
  const r = parentMayAllow(parent, child, request.prompt.action, decision);
  return r.ok ? null : r.reason;
}

/** The narrower of two levels. */
export const narrower = (a: AccessLevel, b: AccessLevel): AccessLevel =>
  accessRank(a) <= accessRank(b) ? a : b;
