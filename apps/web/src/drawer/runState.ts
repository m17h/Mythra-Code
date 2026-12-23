import { CallError } from "@mythra/client";
import type { ProjectId, RunCommandId, ThreadId } from "@mythra/protocol";
import { useRef } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { newValue, useValue } from "../data/value.ts";
import { useFrame } from "../frame/state.tsx";
import { isLive, type RunSession, useRun } from "./data.ts";

/**
 * What the Run control and the Run tab share: the state words for the current session, the last
 * error a Run gesture met (shown in the Run tab, where its fix is), and the request to open the
 * commands dialog.
 */
type RunPhase = "idle" | "starting" | "running" | "stopping" | "ended";

export interface RunView {
  phase: RunPhase;
  /** "Starting", "Running", "Exited", "Failed", "Lost". */
  label: string;
  /** "code 1" for an ended run. */
  detail: string | null;
  /** The ended run failed (a non-zero code, a failed setup, or lost to an engine restart). */
  failed: boolean;
}

export function runView(run: RunSession | undefined): RunView {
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
    default:
  }
  // Stopped on purpose, by the user or an agent: whatever code that gave says nothing.
  if (run.stopped || (run.status === "exited" && run.exitCode === 0)) return idle;
  const detail = run.exitCode === undefined ? null : `code ${run.exitCode}`;
  if (run.status === "exited") return { phase: "ended", label: "Exited", detail, failed: true };
  if (run.status === "failed") {
    const label = run.failedPhase === "setup" ? "Before each run failed" : "Didn't start";
    return { phase: "ended", label, detail, failed: true };
  }
  return { phase: "ended", label: "Lost", detail: null, failed: true };
}

/** What a run is called: its command's name, or the command itself. */
export const runName = (run: RunSession) => run.name ?? run.command;

interface RunError {
  code: string;
  message: string;
  /** What the gesture was starting, to try again. */
  commandId?: RunCommandId | undefined;
}

interface Shared {
  errors: ReadonlyMap<string, RunError>;
  /** The thread whose commands dialog should open. */
  commands: string | null;
}

const shared = newValue<Shared>({ errors: new Map(), commands: null });
const set = (next: Partial<Shared>) => shared.set({ ...shared.get(), ...next });

export const useRunShared = () => useValue(shared);

function setRunError(threadId: string, err: RunError | null) {
  const errors = new Map(shared.get().errors);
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
    const { open, tab } = frame.drawer(threadId);
    if (!open || tab !== "run") frame.toggleDrawer(threadId, true, "run");
  };

  const busy = useRef(false);
  const once = async (fn: () => Promise<unknown>, commandId?: RunCommandId) => {
    if (busy.current) return;
    busy.current = true;
    setRunError(threadId, null);
    try {
      await fn();
    } catch (err) {
      const e = asError(err);
      if (e.state === "noRunCommand") openRunCommands(threadId);
      else {
        setRunError(threadId, { code: e.code, message: e.message, commandId });
        showOutput();
      }
    } finally {
      busy.current = false;
    }
  };

  /** Starts a command (the project's default unless named), in place of whatever runs here. */
  const start = (commandId?: RunCommandId) =>
    once(async () => {
      showOutput();
      const which = commandId ? { commandId } : {};
      if (run && live) await client.call("runSession.restart", { runSessionId: run.id, ...which });
      else await client.call("runSession.start", { threadId: threadId as ThreadId, ...which });
    }, commandId);
  const stop = () =>
    once(async () => {
      if (run && live) await client.call("runSession.stop", { runSessionId: run.id });
    });
  /** The user's yes to running this folder's commands, then what they were starting. */
  const trustAndStart = async (projectId: string, commandId?: RunCommandId) => {
    let trusted = false;
    await once(async () => {
      await client.call("project.trust", { projectId: projectId as ProjectId, trusted: true });
      trusted = true;
    }, commandId);
    if (trusted) await start(commandId);
  };

  return { run, thread, live, canStart, canStop, start, stop, trustAndStart };
}
