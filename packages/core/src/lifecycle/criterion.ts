// Done criteria and verdicts (lifecycle.md §9.4). The user's own events (V2, V3, V5-V7) are a
// reducer; what the evidence says by itself (V4, V8) are two questions the engine asks whenever
// something changed. Which verdict counts, and what "met" means, is `verdictOf` and `isMet` in
// @mythra/protocol: every client decides that too.
import type { CheckRun, Criterion, CriterionEvaluation } from "@mythra/protocol";
import { ok, reject, type Step } from "./types.ts";

export interface CriterionState extends Pick<Criterion, "kind" | "text" | "version" | "removed"> {
  readonly checkId: string | null;
}

/** A verdict that is the user's own word, for the files they looked at. */
interface Judged {
  readonly attempt: "open" | "handedOff" | "archived";
  /** The files are still the ones the user looked at. */
  readonly sameTree: boolean;
}

export type CriterionEvent =
  | { readonly type: "edit"; readonly text: string; readonly checkId: string | null }
  | { readonly type: "remove" }
  | ({ readonly type: "signOff" } & Judged)
  /** `failing`: the verdict that counts is `failed`, and current. */
  | ({ readonly type: "override"; readonly failing: boolean } & Judged)
  | {
      readonly type: "revoke";
      readonly status: CriterionEvaluation["status"];
      readonly revoked: boolean;
    };

export type CriterionEffect =
  /** The new version's text joins the history; the old one stays there. */
  | { readonly type: "keepVersion" }
  /** The criterion let go of this check: one made only for it is disabled. */
  | { readonly type: "releaseCheck"; readonly checkId: string }
  | { readonly type: "addVerdict"; readonly status: "signedOff" | "overridden" }
  | { readonly type: "revokeVerdict" };

export type CriterionStep = Step<CriterionState, CriterionEffect>;

const M = "criterion";

export function reduceCriterion(s: CriterionState, e: CriterionEvent): CriterionStep {
  // The rejection's `from` is what INVALID_STATE answers as `details.state`.
  const refuse = (state: string, why: string): CriterionStep =>
    reject(M, state, e.type, "INVALID_STATE", why);
  if (s.removed) return refuse("removed", "This criterion was removed.");
  const release = (next: string | null): CriterionEffect[] =>
    s.checkId !== null && s.checkId !== next ? [{ type: "releaseCheck", checkId: s.checkId }] : [];

  switch (e.type) {
    case "edit": // V2
      if (e.text === s.text && e.checkId === s.checkId) return ok(s);
      return ok({ ...s, text: e.text, checkId: e.checkId, version: s.version + 1 }, [
        { type: "keepVersion" },
        ...release(e.checkId),
      ]);

    case "remove": // V3
      return ok({ ...s, removed: true }, release(null));

    case "signOff": // V5
    case "override": // V6
      if (e.type === "signOff" && s.kind === "command") {
        return refuse("command", "Only its check can prove a command.");
      }
      if (e.type === "override" && !(s.kind === "command" && e.failing)) {
        return refuse(
          "notFailed",
          "Only a check that fails on the files as they are can be overridden.",
        );
      }
      if (e.attempt !== "open") return refuse(e.attempt, "This attempt isn't open any more.");
      if (!e.sameTree) {
        return reject(
          M,
          "current",
          e.type,
          "STALE_EVIDENCE",
          "The files changed since you looked.",
        );
      }
      return ok(s, [
        { type: "addVerdict", status: e.type === "signOff" ? "signedOff" : "overridden" },
      ]);

    case "revoke": // V7
      if (e.status !== "signedOff" && e.status !== "overridden") {
        return refuse(e.status, "Only a sign-off or an override can be taken back.");
      }
      if (e.revoked) return refuse("revoked", "It was taken back already.");
      return ok(s, [{ type: "revokeVerdict" }]);
  }
}

/**
 * V4: what a run says about a command criterion, or null when it says nothing. An attempt that
 * changed the tests of a reproduction check (M4.4) can still fail it; its pass proves nothing.
 */
export function verdictOfRun(
  c: Pick<CriterionState, "kind" | "checkId" | "removed">,
  check: { readonly version: number },
  run: Pick<CheckRun, "checkId" | "checkVersion" | "target" | "status" | "needsReview">,
): "passed" | "failed" | null {
  if (c.kind !== "command" || c.removed || run.checkId !== c.checkId) return null;
  if (run.target !== "attempt" || run.checkVersion !== check.version) return null;
  if (run.status === "failed") return "failed";
  return run.status === "passed" && !run.needsReview ? "passed" : null;
}

const plain = (s: string): string =>
  ` ${s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

/** V8: the agent's report names this criterion among what it verified. */
export function claimsCriterion(text: string, verified: readonly string[]): boolean {
  const want = plain(text);
  return want.trim() !== "" && verified.some((v) => plain(v).includes(want));
}
