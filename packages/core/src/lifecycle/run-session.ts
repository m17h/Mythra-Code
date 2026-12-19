// Run sessions and terminal sessions (lifecycle.md §7). Rows S1…S12.
import type { AccessLevel, RunSession, TerminalSession } from "@mythra/protocol";
import { armTimer, type CommonEffect, ok, reject, type Step } from "./types.ts";

/** `removed` = an agent start the user rejected (S3); the store deletes the row, it never reaches the wire. */
export type RunStatus = RunSession["status"] | "removed";

export interface RunSessionState {
  readonly status: RunStatus;
  readonly hasSetup: boolean;
  readonly failedPhase?: "setup" | "spawn";
  readonly exitCode?: number;
}

/** Exit code recorded when `T_runStopGrace` forces the Job Object closed (S8). */
export const KILLED_EXIT_CODE = -1;

export interface StartRunInput {
  readonly by: "user" | "agent";
  readonly projectTrusted: boolean;
  readonly runCommandSet: boolean;
  readonly activeSessionOnCheckout: boolean;
  /** `beforeEachRun` is set. */
  readonly hasSetup: boolean;
  readonly accessLevel: AccessLevel;
  readonly threadGrant: boolean;
}

export type RunSessionEvent =
  | { readonly type: "approval"; readonly approved: boolean }
  | { readonly type: "setupExited"; readonly code: number }
  | { readonly type: "spawnFailed" }
  | { readonly type: "stop" }
  | { readonly type: "restart" }
  | { readonly type: "processExited"; readonly code: number }
  | { readonly type: "timer"; readonly name: "T_runStopGrace" }
  | { readonly type: "engineStopped" };

export type RunSessionEffect =
  | CommonEffect
  | { readonly type: "openRunControlRequest" }
  | { readonly type: "spawnSetup" }
  | { readonly type: "spawnRun" }
  | { readonly type: "acquireSharedLease" }
  | { readonly type: "releaseSharedLease" }
  | { readonly type: "sendCtrlBreak" }
  | { readonly type: "closeJobObject" }
  | { readonly type: "startReplacementSession" }
  | { readonly type: "toolResult"; readonly result: "rejected" };

type RunStep = Step<RunSessionState, RunSessionEffect>;
const M = "runSession";

function launch(hasSetup: boolean): RunStep {
  // S1: spawned through mythra-spawn (Job Object) in the checkout; shared lease only.
  return ok({ status: hasSetup ? "preparing" : "running", hasSetup }, [
    { type: "acquireSharedLease" },
    { type: hasSetup ? "spawnSetup" : "spawnRun" },
  ]);
}

/** S1 / S2. */
export function startRunSession(i: StartRunInput): RunStep {
  const why = !i.projectTrusted
    ? "PROJECT_UNTRUSTED"
    : !i.runCommandSet
      ? "no run command"
      : i.activeSessionOnCheckout
        ? "a session is already active on this checkout"
        : null;
  if (why === "PROJECT_UNTRUSTED") return reject(M, "—", "start", "PROJECT_UNTRUSTED");
  if (why !== null) return reject(M, "—", "start", "guardFailed", why);
  // I-S4: an agent needs approval unless its binding is `full` or the thread has a grant.
  if (i.by === "agent" && i.accessLevel !== "full" && !i.threadGrant) {
    return ok({ status: "awaitingApproval", hasSetup: i.hasSetup }, [
      { type: "openRunControlRequest" },
    ]);
  }
  return launch(i.hasSetup);
}

export function reduceRunSession(s: RunSessionState, e: RunSessionEvent): RunStep {
  const bad = (): RunStep => reject(M, s.status, e.type);
  const stopping = (extra: RunSessionEffect[] = []): RunStep =>
    ok({ ...s, status: "stopping" }, [
      { type: "sendCtrlBreak" },
      armTimer("T_runStopGrace"),
      ...extra,
    ]);
  const ended = (next: RunSessionState, extra: RunSessionEffect[] = []): RunStep =>
    ok(next, [...extra, { type: "releaseSharedLease" }]);

  switch (e.type) {
    case "approval": // S3
      if (s.status !== "awaitingApproval") return bad();
      if (e.approved) return launch(s.hasSetup);
      return ok({ ...s, status: "removed" }, [{ type: "toolResult", result: "rejected" }]);

    case "setupExited":
      if (s.status !== "preparing") return bad();
      if (e.code === 0) return ok({ ...s, status: "running" }, [{ type: "spawnRun" }]); // S4
      return ended({ ...s, status: "failed", failedPhase: "setup" }); // S5

    case "spawnFailed":
      if (s.status === "preparing") return ended({ ...s, status: "failed", failedPhase: "setup" }); // S5
      if (s.status === "running") return ended({ ...s, status: "failed", failedPhase: "spawn" }); // S10
      return bad();

    case "stop": // S6
      if (s.status === "preparing" || s.status === "running") return stopping();
      if (s.status === "stopping") return ok(s);
      return bad();

    case "restart": // S12
      if (s.status === "preparing" || s.status === "running") {
        return stopping([{ type: "startReplacementSession" }]);
      }
      return bad();

    case "processExited":
      if (s.status === "stopping" || s.status === "running") {
        return ended({ ...s, status: "exited", exitCode: e.code }); // S7 / S9
      }
      if (s.status === "preparing") return bad(); // setup exits arrive as setupExited
      return terminal(s) ? ok(s) : bad();

    case "timer": // S8
      if (s.status !== "stopping") return ok(s); // stale
      return ended({ ...s, status: "exited", exitCode: KILLED_EXIT_CODE }, [
        { type: "closeJobObject" },
      ]);

    case "engineStopped": // S11: the Job Object already killed the tree.
      if (terminal(s)) return ok(s);
      return ok({ ...s, status: "lost" });
  }
}

export function terminal(s: RunSessionState): boolean {
  return (
    s.status === "exited" || s.status === "failed" || s.status === "lost" || s.status === "removed"
  );
}

// ── Terminal sessions: opening → open → exited(code) | closed ─────────────────────────────────

export type TerminalStatus = TerminalSession["status"];
export type TerminalEvent =
  | { readonly type: "opened" }
  | { readonly type: "exited"; readonly code: number }
  | { readonly type: "close" }
  | { readonly type: "engineStopped" };
export type TerminalEffect =
  { readonly type: "killPtyTree" } | { readonly type: "releaseSharedLease" };

export interface TerminalState {
  readonly status: TerminalStatus;
  readonly exitCode?: number;
}

export function reduceTerminal(
  s: TerminalState,
  e: TerminalEvent,
): Step<TerminalState, TerminalEffect> {
  const done = s.status === "exited" || s.status === "closed";
  if (done)
    return e.type === "close" || e.type === "engineStopped"
      ? ok(s)
      : reject("terminal", s.status, e.type);
  switch (e.type) {
    case "opened":
      return s.status === "opening" ? ok({ status: "open" }) : reject("terminal", s.status, e.type);
    case "exited":
      return ok({ status: "exited", exitCode: e.code }, [{ type: "releaseSharedLease" }]);
    case "close":
      return ok({ status: "closed" }, [{ type: "killPtyTree" }, { type: "releaseSharedLease" }]);
    case "engineStopped":
      return ok({ status: "closed" });
  }
}
