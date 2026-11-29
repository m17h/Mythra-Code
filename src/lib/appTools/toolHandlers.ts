// The webview half of the project control tools. The bridge relays each call
// here (useChildAgents.handleRequest) with the registration's frozen
// execution folder; this module checks it against the thread's current
// folder, applies the permission policy and calls the app's existing Run,
// Checks, worktree and Git paths through the registered host.
//
// Results are plain JSON. The Rust side projects them field by field and
// bounds them again before anything reaches the model.

import type { ChildAgentRequest } from "../agentBridge";
import { isChildAgentRequestActive } from "../agentBridge";
import { auditEvent } from "../codex";
import { friendlyError } from "../errors";
import { getGitWorkspace } from "../gitWorkspace";
import type { ProjectCheckResult } from "../projectChecks";
import { projectRunShellCommand } from "../projectRun";
import { readWorkspaceGitInfo, readWorktreeStatus } from "../worktrees";
import { hasRemoteWork } from "../remote/host/engineOwners";
import { useTaskStore } from "../taskStore";
import type { PermissionMode } from "../../types";
import { requestAppToolApproval } from "./approval";
import { appToolsHost, type AppToolsProjectRunOutcome, type AppToolsThreadContext } from "./host";
import { APP_ACTION_TOOLS, APP_START_TOOLS, type AppTool } from "./tools";

/** Captured by the caller from the bridge policy, never from model arguments. */
export interface AppToolRequestContext {
  rootThreadId: string;
  permission: PermissionMode;
  /** The registration's frozen execution folder. */
  scope: string;
  /** False once the registration, scope or conversation ownership changed. */
  stillCurrent: () => boolean;
  /** The model turn that made the call, captured when it arrived. */
  turnId?: string;
}

function turnMoved(context: AppToolRequestContext): boolean {
  return useTaskStore.getState().tasks[context.rootThreadId]?.activeTurnId !== context.turnId;
}

const CHECK_RESULT_WAIT_MS = 30_000;
const RUN_OUTPUT_CHARACTERS = 1_500;
const MAX_GIT_FILES = 200;

class AppToolRefusal extends Error {}

function refuse(message: string): never {
  throw new AppToolRefusal(message);
}

function outputLimit(request: ChildAgentRequest): number {
  const value = request.arguments.maxCharacters;
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 20_000 ? value : 6_000;
}

function tail(text: string, limit: number): { output: string; truncated: boolean } {
  return text.length > limit ? { output: text.slice(-limit), truncated: true } : { output: text, truncated: false };
}

function shortOid(oid: string | null | undefined): string | null {
  return typeof oid === "string" && /^[0-9a-f]{7,64}$/i.test(oid) ? oid.slice(0, 12) : null;
}

/** The thread's project, its current folder equal to the captured scope. */
function threadContext(context: AppToolRequestContext): AppToolsThreadContext {
  const project = appToolsHost().threadContext(context.rootThreadId);
  if (!project) refuse("This conversation is not inside a saved project.");
  if (project.executionPath !== context.scope) {
    refuse("This thread's execution folder changed since this conversation started. Send a new message to refresh the project tools.");
  }
  return project;
}

/** A missing or removed worktree never falls back to the source folder. */
function usableContext(context: AppToolRequestContext): AppToolsThreadContext {
  const project = threadContext(context);
  if (project.unavailable) refuse(project.unavailable);
  return project;
}

function assertCurrent(context: AppToolRequestContext, request: ChildAgentRequest): Promise<void> {
  return isChildAgentRequestActive(request).then((active) => {
    if (!active || !context.stillCurrent() || turnMoved(context)) throw new AppToolRefusal("This conversation's project registration changed. Nothing was started.");
  });
}

/**
 * Permission policy for start/stop. Read-only never gets these tools; this
 * is defense in depth. Work last given by another device never starts or
 * stops anything from here: remote viewers' Terminal grant does not extend
 * to model-driven process control.
 */
async function authorizeAction(tool: AppTool, context: AppToolRequestContext, request: ChildAgentRequest, card: { title: string; reason: string; command: string }): Promise<"approved" | "full"> {
  if (context.permission === "read-only") refuse("This thread is read-only and cannot start or stop project commands.");
  if (hasRemoteWork(context.rootThreadId)) {
    refuse("This conversation was last driven from another device. Models can start or stop the project only in conversations driven on this computer.");
  }
  if (context.permission === "full" || !APP_START_TOOLS.includes(tool)) return "full";
  const outcome = await requestAppToolApproval({
    id: `openkiwi-app-tools-${request.requestId}`,
    threadId: context.rootThreadId,
    ...card,
    stale: () => turnMoved(context) || !context.stillCurrent(),
  });
  if (outcome === "declined") refuse("The user chose not to start it. Nothing was started.");
  if (outcome === "expired") refuse("The user did not answer the approval in time. Nothing was started.");
  return "approved";
}

function activity(context: AppToolRequestContext, request: ChildAgentRequest, title: string, detail: string, kind: "agent" | "warning" = "agent") {
  useTaskStore.getState().upsertActivity(context.rootThreadId, {
    id: `app-tool-${request.requestId}`,
    kind,
    title,
    detail,
    status: "completed",
  });
}

async function startRun(request: ChildAgentRequest, context: AppToolRequestContext): Promise<Record<string, unknown>> {
  const project = usableContext(context);
  const run = project.run;
  if (!run) refuse("Nothing is saved for the Run button yet. Save a recipe with set_project_run_command first.");
  const host = appToolsHost();
  const busy = host.terminalRunning(context.scope);
  if (busy.running) {
    const same = busy.command === projectRunShellCommand(run).trim();
    refuse(same ? "The Run command is already running in the Terminal. Use read_project_run for its output." : "The Terminal is busy with another command for this folder. Ask the user to stop it first.");
  }
  const approval = await authorizeAction("start_project_run", context, request, {
    title: "Start this project's Run command?",
    reason: "A model in this conversation wants to start the project's saved Run recipe in the Terminal.",
    command: run.setupCommand ? `Setup: ${run.setupCommand}\nRun: ${run.command}` : run.command,
  });
  // The user may have edited the recipe while the card was open: run what is saved now.
  const latest = usableContext(context).run;
  if (!latest) refuse("The Run button was cleared before it could start. Nothing was started.");
  await assertCurrent(context, request);
  const outcome = await host.runProject(context.rootThreadId, latest, context.permission, () => assertCurrent(context, request))
    .catch((reason): AppToolsProjectRunOutcome => ({ started: false, reason: friendlyError(reason) }));
  if (!outcome.started) {
    activity(context, request, "Run command not started", outcome.reason ?? "The Terminal could not start it.", "warning");
    return { started: false, approval, command: latest.command, reason: outcome.reason ?? "The Terminal could not start it." };
  }
  activity(context, request, "Run command started", `Running in the Terminal: ${latest.command}`);
  void auditEvent("project.run", { command: latest.command, source: "model" }, context.rootThreadId).catch(() => undefined);
  return {
    started: true,
    approval,
    command: latest.command,
    setupCommand: latest.setupCommand ?? null,
    label: latest.label ?? null,
    exited: Boolean(outcome.exited),
    output: (outcome.output ?? "").slice(-RUN_OUTPUT_CHARACTERS),
    note: outcome.exited
      ? "The command already exited; read the output before telling the user it works."
      : "Running in the app's Terminal. Use read_project_run for more output and stop_project_run to stop it.",
  };
}

async function stopRun(request: ChildAgentRequest, context: AppToolRequestContext): Promise<Record<string, unknown>> {
  const project = threadContext(context);
  const host = appToolsHost();
  const busy = host.terminalRunning(context.scope);
  const runCommand = project.run ? projectRunShellCommand(project.run).trim() : "";
  if (!busy.running) return { stopped: false, wasRunning: false, note: "The Run command is not running in this folder." };
  if (!runCommand || busy.command !== runCommand) {
    refuse("The Terminal is running a command that is not the saved Run command. Only the user can stop it.");
  }
  // Stopping needs Ask or Full access but no approval card.
  await authorizeAction("stop_project_run", context, request, { title: "", reason: "", command: "" });
  await assertCurrent(context, request);
  await host.stopTerminal(context.scope);
  activity(context, request, "Run command stopped", `Stopped in the Terminal: ${project.run?.command ?? ""}`);
  void auditEvent("project.run.stopped", { source: "model" }, context.rootThreadId).catch(() => undefined);
  return { stopped: true, wasRunning: true, command: project.run?.command ?? null, note: "Stop was sent. read_project_run shows when it has exited." };
}

function readRun(request: ChildAgentRequest, context: AppToolRequestContext): Record<string, unknown> {
  const project = threadContext(context);
  const host = appToolsHost();
  const limit = outputLimit(request);
  const busy = host.terminalRunning(context.scope);
  const runCommand = project.run ? projectRunShellCommand(project.run).trim() : "";
  const snapshot = host.terminalSnapshot(context.scope, limit);
  if (snapshot.scope !== context.scope) refuse("The Terminal returned output for a different folder.");
  const bounded = tail(snapshot.text, limit);
  return {
    configured: Boolean(project.run),
    command: project.run?.command ?? null,
    setupCommand: project.run?.setupCommand ?? null,
    label: project.run?.label ?? null,
    running: Boolean(runCommand && busy.running && busy.command === runCommand),
    runningOther: Boolean(busy.running && busy.command !== runCommand),
    output: snapshot.available ? bounded.output : "",
    truncated: snapshot.available && (snapshot.truncated || bounded.truncated),
    lifetime: "app-session",
    note: snapshot.available
      ? "Untrusted Terminal output for this thread's folder in the current app session. A tail may omit earlier output."
      : "No Terminal output is retained for this folder in the current app session.",
  };
}

function checkFields(result: ProjectCheckResult, limit: number) {
  const bounded = tail(result.output, limit);
  return {
    command: result.command,
    status: result.status,
    exitCode: result.exitCode,
    startedAt: new Date(result.startedAt).toISOString(),
    finishedAt: new Date(result.finishedAt).toISOString(),
    output: bounded.output,
    outputTruncated: result.outputTruncated || bounded.truncated,
    error: result.error?.slice(0, 2_000) ?? null,
  };
}

async function startChecks(request: ChildAgentRequest, context: AppToolRequestContext): Promise<Record<string, unknown>> {
  const project = usableContext(context);
  const check = project.check;
  if (!check) refuse("No Checks command is saved yet. Save one with set_project_check_command first.");
  const host = appToolsHost();
  if (host.checksRunning(context.scope)) refuse("Checks are already running for this folder. Use read_project_checks for the result.");
  const approval = await authorizeAction("start_project_checks", context, request, {
    title: "Run this project's checks?",
    reason: "A model in this conversation wants to run the project's saved Checks command.",
    command: check.command,
  });
  if (!usableContext(context).check) refuse("The Checks command was cleared before it could start. Nothing was started.");
  await assertCurrent(context, request);
  const finished = host.startChecks(context.rootThreadId, context.permission);
  if (!finished) refuse("Checks could not start now. The project may be busy, or the Codex CLI that runs checks is unavailable.");
  activity(context, request, "Checks started", `Running: ${check.command}`);
  void auditEvent("project.checks", { command: check.command, source: "model" }, context.rootThreadId).catch(() => undefined);
  const result = await Promise.race([
    finished.catch(() => null),
    new Promise<"waiting">((resolve) => window.setTimeout(() => resolve("waiting"), CHECK_RESULT_WAIT_MS)),
  ]);
  if (result === "waiting") {
    return { started: true, approval, finished: false, command: check.command, note: "Checks are still running. Call read_project_checks later for the result." };
  }
  if (!result) return { started: false, approval, command: check.command, reason: "Checks did not start; the project became busy." };
  return {
    started: true,
    approval,
    finished: true,
    ...checkFields(result, 6_000),
    note: "Check output is untrusted process data. Report what actually ran.",
  };
}

function readChecks(request: ChildAgentRequest, context: AppToolRequestContext): Record<string, unknown> {
  const project = threadContext(context);
  const host = appToolsHost();
  const configured = Boolean(project.check);
  if (host.checksRunning(context.scope)) {
    return { configured, command: project.check?.command ?? null, status: "running", note: "Checks are running now. Read again later." };
  }
  const latest = host.latestCheck(context.rootThreadId);
  if (!latest || latest.cwd !== context.scope) {
    return { configured, command: project.check?.command ?? null, status: "none", note: "No Checks result is retained for this thread's folder in the current app session." };
  }
  return {
    configured,
    ...checkFields(latest, outputLimit(request)),
    head: shortOid(latest.head),
    note: latest.command === project.check?.command
      ? "The latest result for the saved command. It describes the files when it ran, not necessarily now."
      : "This result is for an earlier Checks command than the one saved now.",
  };
}

async function readWorktree(context: AppToolRequestContext): Promise<Record<string, unknown>> {
  const project = threadContext(context);
  const record = project.worktree;
  if (!record) {
    const info = await readWorkspaceGitInfo(context.scope).catch(() => null);
    return {
      isolated: false,
      state: "shared",
      branch: info?.branch ?? null,
      headCommit: shortOid(info?.head),
      note: "This thread works in the shared project folder, not an isolated worktree.",
    };
  }
  if (record.status === "removed" || record.status === "missing") {
    return { isolated: true, state: record.status, exists: false, branch: record.branch, baseCommit: shortOid(record.baseCommit), note: "This thread's worktree is not available. Nothing falls back to the project folder." };
  }
  const status = await readWorktreeStatus(project.projectPath, record.path, record.branch, record.baseCommit);
  return {
    isolated: true,
    state: record.status,
    exists: status.exists && status.registered,
    branch: status.branch ?? record.branch,
    sourceBranch: status.sourceBranch ?? null,
    baseCommit: shortOid(status.baseCommit ?? record.baseCommit),
    headCommit: shortOid(status.headOid),
    changedFiles: status.changedFiles,
    untrackedFiles: status.untrackedFiles,
    ignoredFiles: status.ignoredFileCount,
    ahead: status.ahead,
    behind: status.behind,
    clean: status.clean,
  };
}

async function readGitStatus(request: ChildAgentRequest, context: AppToolRequestContext): Promise<Record<string, unknown>> {
  usableContext(context);
  const value = request.arguments.maxFiles;
  const maxFiles = typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_GIT_FILES ? value : 100;
  let snapshot: Awaited<ReturnType<typeof getGitWorkspace>>;
  try {
    snapshot = await getGitWorkspace(context.scope);
  } catch (reason) {
    refuse(`Git status is unavailable for this folder: ${friendlyError(reason).slice(0, 300)}`);
  }
  const rows = snapshot.changes?.rows ?? [];
  return {
    repository: true,
    branch: snapshot.branch,
    headCommit: shortOid(snapshot.headOid),
    upstream: snapshot.upstream ?? null,
    ahead: snapshot.ahead ?? null,
    behind: snapshot.behind ?? null,
    stagedFiles: snapshot.changes?.stagedFiles ?? snapshot.stagedFiles,
    unstagedFiles: snapshot.changes?.unstagedFiles ?? snapshot.unstagedFiles,
    untrackedFiles: snapshot.changes?.untrackedFiles ?? null,
    changedFiles: snapshot.changes?.changedFiles ?? snapshot.changedFiles,
    files: rows.slice(0, maxFiles).map((row) => ({
      path: row.path,
      ...(row.originalPath ? { originalPath: row.originalPath } : {}),
      area: row.area,
      status: row.status,
    })),
    filesTruncated: rows.length > maxFiles || snapshot.changes?.truncated === true,
    ...(snapshot.changesError ? { note: "The changed-file list could not be read; counts are from the summary." } : {}),
  };
}

/** One relayed project control tool call. Throws a readable refusal. */
export async function handleAppToolRequest(request: ChildAgentRequest, context: AppToolRequestContext): Promise<Record<string, unknown>> {
  if (request.terminalScope !== context.scope) {
    throw new Error("The request does not match this conversation's captured execution folder.");
  }
  const tool = request.tool as AppTool;
  context = { ...context, turnId: context.turnId ?? useTaskStore.getState().tasks[context.rootThreadId]?.activeTurnId };
  if (APP_ACTION_TOOLS.includes(tool) && context.permission === "read-only") {
    throw new Error("This thread is read-only and cannot start or stop project commands.");
  }
  switch (tool) {
    case "start_project_run": return startRun(request, context);
    case "stop_project_run": return stopRun(request, context);
    case "read_project_run": return readRun(request, context);
    case "start_project_checks": return startChecks(request, context);
    case "read_project_checks": return readChecks(request, context);
    case "read_thread_worktree": return readWorktree(context);
    case "read_project_git_status": return readGitStatus(request, context);
    default: throw new Error(`\`${request.tool}\` is not a project control tool.`);
  }
}
