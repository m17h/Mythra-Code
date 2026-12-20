import { CallError } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useRef, useSyncExternalStore } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { useFrame } from "../frame/state.tsx";
import { isLive, type RunSession, useRun } from "./data.ts";

/**
 * What the Run control and the Run tab share: the state words for the current session, the last
 * error a Run gesture met (shown in the Run tab, where its fix is), the sessions you stopped (they
 * read as idle, not as a failure), and the request to open the commands dialog.
 */
export type RunPhase = "idle" | "starting" | "running" | "stopping" | "ended";

export interface RunView {
  phase: RunPhase;
  /** "Starting", "Running", "Exited", "Failed", "Lost". */
  label: string;
  /** "code 1" for an ended run. */
  detail: string | null;
  /** The ended run failed (a non-zero code, a failed setup, or lost to an engine restart). */
  failed: boolean;
}

export function runView(run: RunSession | undefined, stopped: ReadonlySet<string>): RunView {
  const idle: RunView = { phase: "idle", label: "Run", detail: null, failed: false };
  if (!run) return idle;
  switch (run.status) {
    case "awaitingApproval":
    case "preparing":
      return { phase: "starting", label: "Starting", detail: null, failed: false };
    case "running":
      return { phase: "running", label: "Running", detail: null, failed: false };
    case "stopping":
      return { phase: "stopping", label: "Stopping", detail: null, failed: false };
    case "exited":
      if (stopped.has(run.id) || run.exitCode === 0) return idle;
      return {
        phase: "ended",
        label: "Exited",
        detail: run.exitCode === undefined ? null : `code ${run.exitCode}`,
        failed: true,
      };
    case "failed":
      return {
        phase: "ended",
        label: run.failedPhase === "setup" ? "Before each run failed" : "Didn't start",
        detail: run.exitCode === undefined ? null : `code ${run.exitCode}`,
        failed: true,
      };
    default:
      return { phase: "ended", label: "Lost", detail: null, failed: true };
  }
}

interface Shared {
  stopped: ReadonlySet<string>;
  errors: ReadonlyMap<string, { code: string; message: string }>;
  /** The thread whose commands dialog should open, with Find started when nothing is set. */
  commands: string | null;
}

let shared: Shared = { stopped: new Set(), errors: new Map(), commands: null };
const listeners = new Set<() => void>();
const set = (next: Partial<Shared>) => {
  shared = { ...shared, ...next };
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useRunShared(): Shared {
  return useSyncExternalStore(subscribe, () => shared);
}

export function setRunError(threadId: string, err: { code: string; message: string } | null) {
  const errors = new Map(shared.errors);
  if (err) errors.set(threadId, err);
  else errors.delete(threadId);
  set({ errors });
}

export function openRunCommands(threadId: string | null) {
  set({ commands: threadId });
}

function asError(err: unknown) {
  if (!(err instanceof CallError)) return { code: "ERROR", message: String(err), state: null };
  const d = err.details as { state?: unknown } | null | undefined;
  return {
    code: err.code,
    message: err.message,
    state: typeof d?.state === "string" ? d.state : null,
  };
}

/** Run, Stop and Restart for a thread, each one command per gesture. */
export function useRunActions(threadId: string) {
  const client = useClient();
  const frame = useFrame();
  const { run, thread } = useRun(threadId);
  const canStart = useCanCall("runSession.start");
  const canStop = useCanCall("runSession.stop");
  const live = isLive(run);

  const showOutput = () => {
    if (!frame.drawer(threadId).open) frame.toggleDrawer(threadId, true, "run");
  };

  const busy = useRef(false);
  const once = async (fn: () => Promise<unknown>) => {
    if (busy.current) return;
    busy.current = true;
    setRunError(threadId, null);
    try {
      await fn();
    } catch (err) {
      const e = asError(err);
      if (e.state === "noRunCommand") openRunCommands(threadId);
      else {
        setRunError(threadId, { code: e.code, message: e.message });
        showOutput();
      }
    } finally {
      busy.current = false;
    }
  };

  const start = () =>
    once(async () => {
      showOutput();
      await client.call("runSession.start", { threadId: threadId as ThreadId });
    });
  const stop = () =>
    once(async () => {
      if (!run || !live) return;
      set({ stopped: new Set(shared.stopped).add(run.id) });
      await client.call("runSession.stop", { runSessionId: run.id });
    });
  const restart = () =>
    once(async () => {
      if (!run) return;
      showOutput();
      if (!live) {
        await client.call("runSession.start", { threadId: threadId as ThreadId });
        return;
      }
      set({ stopped: new Set(shared.stopped).add(run.id) });
      await client.call("runSession.restart", { runSessionId: run.id });
    });

  return { run, thread, live, canStart, canStop, start, stop, restart };
}
