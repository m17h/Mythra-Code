// Checkout leases (lifecycle.md §6). One lease per checkout *identity* (resolved real path + volume/file
// id); the store keys rows by identity, so every path alias reaches the same lease. Rows L1…L10.
import type { CheckoutLease, CheckRunId, LeaseWriter, ThreadId, TurnId } from "@mythra/protocol";
import { armTimer, type CommonEffect, ok, reject, type Step } from "./types.ts";

export type LeaseHolder =
  | { readonly kind: "turn"; readonly turnId: TurnId; readonly groupThreadId: ThreadId }
  | { readonly kind: "checkRun"; readonly checkRunId: CheckRunId; readonly threadId: ThreadId }
  | {
      readonly kind: "gitOp";
      readonly op: "keep" | "handoff" | "remove" | "land" | "undo" | "tick" | "commit";
      readonly opId: string;
    };

/** A process recorded as the writer, verified by pid + start time + exe path (never by name). */
export interface VerifiedProcess {
  readonly pid: number;
  readonly startTime: string;
  readonly exePath: string;
}

export interface LeaseState {
  readonly state: CheckoutLease["state"];
  readonly writer?: LeaseWriter;
  /** Holder ids inside the writer: turn ids for a group, else the one check-run or op id. */
  readonly members: readonly string[];
  /** The check run's thread (`LeaseWriter` does not carry it). */
  readonly checkThreadId?: ThreadId;
  readonly shared: CheckoutLease["shared"];
  readonly quarantine?: VerifiedProcess & { readonly threadIds: readonly ThreadId[] };
}

export type LeaseEvent =
  | { readonly type: "acquire"; readonly holder: LeaseHolder }
  | { readonly type: "release"; readonly holderId: string }
  | { readonly type: "sharedAcquire"; readonly kind: "runSession" | "terminal" }
  | { readonly type: "sharedRelease"; readonly kind: "runSession" | "terminal" }
  /** L7: recovery found the recorded writer process alive and verified. */
  | {
      readonly type: "recoveredAliveWriter";
      readonly process: VerifiedProcess;
      readonly threadIds: readonly ThreadId[];
    }
  /** §10.4: recovery found a `held` lease whose writer is not alive; also a clean start (I-L5). */
  | { readonly type: "recoveredWriterGone" }
  /** L8: `T_quarantinePoll` or `resolveQuarantine(recheck)` with the verification result. */
  | { readonly type: "quarantineCheck"; readonly processAlive: boolean }
  /** L9: `resolveQuarantine(terminate)`. */
  | { readonly type: "terminate"; readonly processAlive: boolean }
  /** L10: `handoff.start` into the same checkout. */
  | {
      readonly type: "handoff";
      readonly sourceGroupIdle: boolean;
      readonly targetThreadId: ThreadId;
      readonly targetTurnId: TurnId;
    };

export type LeaseEffect =
  | CommonEffect
  | { readonly type: "wakeWaiters" }
  | { readonly type: "requesterWaits"; readonly holder: LeaseHolder }
  | { readonly type: "cancelCheck"; readonly checkRunId: CheckRunId; readonly reason: "superseded" }
  | {
      readonly type: "setThreadHold";
      readonly reason: "checkoutQuarantined";
      readonly threadIds: readonly ThreadId[];
    }
  | {
      readonly type: "clearThreadHold";
      readonly reason: "checkoutQuarantined";
      readonly threadIds: readonly ThreadId[];
    }
  | { readonly type: "killVerifiedProcessTree"; readonly process: VerifiedProcess };

type LeaseStep = Step<LeaseState, LeaseEffect>;
const M = "lease";

export const FREE_LEASE: LeaseState = {
  state: "free",
  members: [],
  shared: { runSessions: 0, terminals: 0 },
};

function holderId(h: LeaseHolder): string {
  return h.kind === "turn" ? h.turnId : h.kind === "checkRun" ? h.checkRunId : h.opId;
}

function writerOf(h: LeaseHolder): LeaseWriter {
  if (h.kind === "turn") return { kind: "turnGroup", threadId: h.groupThreadId };
  if (h.kind === "checkRun") return { kind: "checkRun", checkRunId: h.checkRunId };
  return { kind: "gitOp", op: h.op };
}

function held(s: LeaseState, h: LeaseHolder): LeaseState {
  const { checkThreadId: _, ...rest } = s;
  const next: LeaseState = { ...rest, state: "held", writer: writerOf(h), members: [holderId(h)] };
  return h.kind === "checkRun" ? { ...next, checkThreadId: h.threadId } : next;
}

function toFree(s: LeaseState): LeaseState {
  return { ...FREE_LEASE, shared: s.shared };
}

function sharedCount(s: LeaseState): number {
  return s.shared.runSessions + s.shared.terminals;
}

export function reduceLease(s: LeaseState, e: LeaseEvent): LeaseStep {
  const bad = (code?: "LEASE_BUSY" | "CHECKOUT_QUARANTINED"): LeaseStep =>
    reject(M, s.state, e.type, code);
  switch (e.type) {
    case "acquire": {
      const h = e.holder;
      // Removing a checkout would pull it from under a Run session or terminal (shared holders).
      if (h.kind === "gitOp" && h.op === "remove" && sharedCount(s) > 0) return bad("LEASE_BUSY");
      // Undo rewrites files under a running app (decisions/0010); a terminal is the user's own.
      if (h.kind === "gitOp" && h.op === "undo" && s.shared.runSessions > 0) {
        return bad("LEASE_BUSY");
      }
      if (s.state === "free") return ok(held(s, h)); // L1
      if (s.state === "held" && s.writer) {
        const w = s.writer;
        if (h.kind === "turn" && w.kind === "turnGroup" && w.threadId === h.groupThreadId) {
          if (s.members.includes(h.turnId)) return ok(s);
          return ok({ ...s, members: [...s.members, h.turnId] }); // L2
        }
        if (h.kind === "turn" && w.kind === "checkRun") {
          // L5: the check is cancelled first; the turn waits for its release (L4 wakes it), so the
          // check's process tree is gone before the turn can write. Any turn on the checkout wins:
          // the check observes a tree that turn is about to change (NOTES.md 14).
          return ok(s, [
            { type: "cancelCheck", checkRunId: w.checkRunId, reason: "superseded" },
            { type: "requesterWaits", holder: h },
          ]);
        }
      }
      // L6 (and a quarantined checkout): turns and checks wait; git ops get an error.
      if (h.kind === "gitOp")
        return bad(s.state === "quarantined" ? "CHECKOUT_QUARANTINED" : "LEASE_BUSY");
      return ok(s, [{ type: "requesterWaits", holder: h }]);
    }

    case "release": {
      if (s.state !== "held" || !s.members.includes(e.holderId)) return bad();
      const members = s.members.filter((m) => m !== e.holderId);
      if (members.length > 0) return ok({ ...s, members }); // L3
      return ok(toFree(s), [{ type: "wakeWaiters" }]); // L4
    }

    case "sharedAcquire":
    case "sharedRelease": {
      // Run sessions and terminals never block writers.
      const key = e.kind === "runSession" ? "runSessions" : "terminals";
      const n = s.shared[key] + (e.type === "sharedAcquire" ? 1 : -1);
      if (n < 0) return bad();
      return ok({ ...s, shared: { ...s.shared, [key]: n } });
    }

    case "recoveredAliveWriter": // L7 (I-L4)
      return ok(
        {
          ...FREE_LEASE,
          state: "quarantined",
          quarantine: { ...e.process, threadIds: e.threadIds },
        },
        [
          { type: "setThreadHold", reason: "checkoutQuarantined", threadIds: e.threadIds },
          { type: "addDeskEntry", kind: "checkoutQuarantined" },
          armTimer("T_quarantinePoll"),
        ],
      );

    case "recoveredWriterGone":
      // Run sessions and terminals never survive the engine (S11), so recovery zeroes them too.
      return s.state === "held" ? ok(FREE_LEASE) : ok({ ...s, shared: FREE_LEASE.shared });

    case "quarantineCheck": // L8
      if (s.state !== "quarantined" || !s.quarantine) return bad();
      if (e.processAlive) return ok(s, [armTimer("T_quarantinePoll")]);
      return ok(toFree(s), unquarantine(s.quarantine.threadIds));

    case "terminate": {
      // L9: only the verified process tree, never by name or an unverified pid (I-E6).
      if (s.state !== "quarantined" || !s.quarantine) return bad();
      const { threadIds, ...process } = s.quarantine;
      const kill: LeaseEffect[] = e.processAlive
        ? [{ type: "killVerifiedProcessTree", process }]
        : [];
      return ok(toFree(s), [...kill, ...unquarantine(threadIds)]);
    }

    case "handoff": {
      // L10: the handoff op hands the lease to the target's group in one transaction.
      const w = s.writer;
      if (s.state !== "held" || w?.kind !== "gitOp" || w.op !== "handoff") return bad();
      if (!e.sourceGroupIdle)
        return reject(M, s.state, e.type, "guardFailed", "source group active");
      return ok(held(s, { kind: "turn", turnId: e.targetTurnId, groupThreadId: e.targetThreadId }));
    }
  }
}

function unquarantine(threadIds: readonly ThreadId[]): LeaseEffect[] {
  return [
    { type: "clearThreadHold", reason: "checkoutQuarantined", threadIds },
    { type: "removeDeskEntry", kind: "checkoutQuarantined" },
  ];
}
