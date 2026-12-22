// Check runs, check definitions and freshness (lifecycle.md §9). Rows K1…K11.
import type { CheckDefinition, CheckRun, Freshness, StaleReason } from "@mythra/protocol";
import { armTimer, type CommonEffect, ok, reject, type Step } from "./types.ts";

export type CheckRunStatus = CheckRun["status"];
export type CancelReason = NonNullable<CheckRun["cancelReason"]>;

export interface CheckRunState {
  readonly status: CheckRunStatus;
  readonly leaseHeld: boolean;
  readonly tree?: string;
  readonly treeAfter?: string;
  readonly exitCode?: number;
  readonly mutated?: boolean;
  readonly mutatedFiles?: readonly string[];
  readonly cancelReason?: CancelReason;
}

export interface QueueCheckInput {
  readonly projectTrusted: boolean;
  readonly definition: CheckDefinition["state"];
  /** No active turn and no running shared child on the thread's writer group (I-K3). */
  readonly writerGroupIdle: boolean;
}

export type CheckRunEvent =
  | { readonly type: "leaseAcquired" }
  /** K3/K4: the `checkBefore` snapshot is taken and the definition's input hashes compared. */
  | { readonly type: "prepared"; readonly tree: string; readonly inputsMatch: boolean }
  | { readonly type: "processExited"; readonly code: number }
  /** K6: the `checkAfter` snapshot. */
  | {
      readonly type: "verified";
      readonly treeAfter: string;
      readonly mutatedFiles: readonly string[];
    }
  | { readonly type: "timer"; readonly name: "T_checkTimeout" }
  | { readonly type: "cancel"; readonly reason: "user" | "superseded" }
  | { readonly type: "spawnFailed" }
  | { readonly type: "engineStopped" };

export type CheckRunEffect =
  | CommonEffect
  | { readonly type: "acquireLease" }
  | { readonly type: "captureSnapshot"; readonly kind: "checkBefore" | "checkAfter" }
  | { readonly type: "spawnCheck" }
  | { readonly type: "killJob" }
  | { readonly type: "releaseLease" }
  | { readonly type: "updateReceipt" }
  | { readonly type: "markDefinitionNeedsReapproval" };

type CheckStep = Step<CheckRunState, CheckRunEffect>;
const M = "checkRun";

/** K1. */
export function queueCheckRun(i: QueueCheckInput): CheckStep {
  if (!i.projectTrusted) return reject(M, "—", "queue", "PROJECT_UNTRUSTED");
  if (i.definition !== "approved") return reject(M, "—", "queue", "guardFailed", "not approved"); // I-K2
  if (!i.writerGroupIdle) return reject(M, "—", "queue", "guardFailed", "writer group active"); // I-K3
  return ok({ status: "queued", leaseHeld: false }, [{ type: "acquireLease" }]);
}

const LIVE: readonly CheckRunStatus[] = ["queued", "preparing", "running", "verifying"];
export const isCheckLive = (s: CheckRunStatus): boolean => LIVE.includes(s);

export function reduceCheckRun(s: CheckRunState, e: CheckRunEvent): CheckStep {
  const bad = (): CheckStep => reject(M, s.status, e.type);
  const release: CheckRunEffect[] = s.leaseHeld ? [{ type: "releaseLease" }] : [];
  const free = { ...s, leaseHeld: false };

  switch (e.type) {
    case "leaseAcquired": // K2
      if (s.status !== "queued") return bad();
      return ok({ ...s, status: "preparing", leaseHeld: true }, [
        { type: "captureSnapshot", kind: "checkBefore" },
      ]);

    case "prepared":
      if (s.status !== "preparing") return bad();
      if (!e.inputsMatch) {
        return ok({ ...free, status: "cancelled", tree: e.tree }, [
          ...release,
          { type: "markDefinitionNeedsReapproval" },
          { type: "addDeskEntry", kind: "checkNeedsReapproval" },
        ]); // K4
      }
      return ok({ ...s, status: "running", tree: e.tree }, [
        { type: "spawnCheck" },
        armTimer("T_checkTimeout"),
      ]); // K3

    case "processExited": // K5
      if (s.status !== "running") return bad();
      return ok({ ...s, status: "verifying", exitCode: e.code }, [
        { type: "captureSnapshot", kind: "checkAfter" },
      ]);

    case "verified": {
      // K6
      if (s.status !== "verifying") return bad();
      const status = s.exitCode === 0 ? "passed" : "failed";
      return ok(
        {
          ...free,
          status,
          treeAfter: e.treeAfter,
          mutated: s.tree !== e.treeAfter,
          mutatedFiles: e.mutatedFiles,
        },
        [...release, { type: "updateReceipt" }],
      );
    }

    case "timer": // K7
      if (s.status !== "running") return ok(s); // stale
      return ok({ ...free, status: "timedOut" }, [{ type: "killJob" }, ...release]);

    case "cancel": // K8 (`superseded` comes from L5)
      if (s.status !== "queued" && s.status !== "preparing" && s.status !== "running") return bad();
      return ok({ ...free, status: "cancelled", cancelReason: e.reason }, [
        ...(s.status === "running" ? [{ type: "killJob" } as const] : []),
        ...release,
      ]);

    case "spawnFailed": // K9
      if (s.status !== "preparing" && s.status !== "running") return bad();
      return ok({ ...free, status: "errored" }, release);

    case "engineStopped": // K10
      if (!isCheckLive(s.status)) return ok(s);
      return ok({ ...free, status: "cancelled", cancelReason: "engineStopped" });
  }
}

// ── §9.2 Definition ────────────────────────────────────────────────────────────────────────────

export type DefinitionState = CheckDefinition["state"];
export type DefinitionEvent =
  /** Command or cwd changed outside `checks.save`, or an input file's hash changed in the base. */
  | { readonly type: "changed" }
  /** `checks.save`: a new approved version replaces this one. */
  | { readonly type: "saved" }
  | { readonly type: "reapprove" }
  | { readonly type: "setEnabled"; readonly enabled: boolean };

export function reduceDefinition(
  s: DefinitionState,
  e: DefinitionEvent,
): Step<DefinitionState, never> {
  const bad = (): Step<DefinitionState, never> => reject("checkDefinition", s, e.type);
  switch (e.type) {
    case "changed":
      return s === "approved" ? ok("needsReapproval") : ok(s);
    case "saved":
      return ok("approved");
    case "reapprove":
      return s === "needsReapproval" ? ok("approved") : bad();
    case "setEnabled":
      if (s === "needsReapproval") return bad();
      return ok(e.enabled ? "approved" : "disabled");
  }
}

/** A check made for one task's done criterion runs only for that task's attempts (§9.4). */
export function checkRunsFor(d: Pick<CheckDefinition, "taskId">, taskId: string | null): boolean {
  return d.taskId === undefined || d.taskId === taskId;
}

// ── §9.3 Freshness [M4.2]: a pure function of the trees and versions ───────────────────────────

/** What a result was made for, and how that is now. A Receipt has only its tree. */
export interface FreshnessInput {
  /** The attempt's files now; null while they're being read, or when they can't be. */
  readonly liveTree: string | null;
  readonly resultTree: string;
  /** A check run, or a verdict that came from one. */
  readonly check?: {
    readonly ranVersion: number;
    readonly version: number;
    readonly state: DefinitionState;
  };
  /** A verdict. */
  readonly criterion?: { readonly judgedVersion: number; readonly version: number };
  readonly reproduction?: { readonly baseResultTree: string; readonly taskBaseTree: string };
}

export function freshness(i: FreshnessInput): Freshness {
  // Every reason that applies is kept, so the UI can say why.
  const reasons: StaleReason[] = [];
  if (i.liveTree !== null && i.liveTree !== i.resultTree) reasons.push("treeChanged");
  if (i.check && (i.check.version !== i.check.ranVersion || i.check.state !== "approved")) {
    reasons.push("definitionChanged");
  }
  if (i.criterion && i.criterion.version !== i.criterion.judgedVersion) {
    reasons.push("criterionChanged");
  }
  if (i.reproduction && i.reproduction.baseResultTree !== i.reproduction.taskBaseTree) {
    reasons.push("baseChanged");
  }
  if (reasons.length > 0) return { state: "stale", reasons };
  return { state: i.liveTree === null ? "unknown" : "current" };
}

/** K11 [M4]: a reproduction check also needs a base run unless one is cached for this key. */
export function needsBaseRun(
  cachedBaseKeys: ReadonlySet<string>,
  baseTree: string,
  version: number,
) {
  return !cachedBaseKeys.has(`${baseTree}:${version}`);
}
