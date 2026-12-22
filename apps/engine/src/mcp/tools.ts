// The `/mcp` tool handlers (subagents.md §2.3, PLAN M3.5). Delegation and `mythra_report` go to
// the engine's agent API; Run, checks and a parent's answer to its child's request go through the
// same commands the UI sends, as the agent principal, so the engine applies its own rules
// (lifecycle.md S2, R10). Every call runs once: a failure comes back as a tool error and nothing
// is retried (PLAN §2).
import { randomUUID } from "node:crypto";
import type { engine } from "@mythra/core";
import type { Principal, RpcError, RunSession, Scope, TopicName } from "@mythra/protocol";
import {
  AGENT_TOOLS,
  type AgentToolName,
  type McpErrorCode,
  type McpToolError,
  type RequestAnswerArgs,
} from "@mythra/protocol/mcp";
import { CHAT_REFUSAL, DELEGATE_ONLY, PROJECT_ONLY } from "./descriptions.ts";
import type { Credential } from "./registry.ts";

/** What the endpoint needs from the engine; `core.Engine` satisfies it. */
export interface McpEngine {
  readonly agent: engine.AgentApi;
  dispatch(p: Principal, e: engine.Envelope): Promise<engine.DispatchReply>;
  snapshot(topic: TopicName, params?: Record<string, string>): Promise<{ snapshot: unknown }>;
}

export interface ToolResult {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface CallContext {
  cred: Credential;
  signal: AbortSignal;
  log: (msg: string) => void;
}

const AGENT_SCOPES: Scope[] = ["view", "host", "stop"];
const TERMINAL_RUN = new Set(["exited", "failed", "lost"]);
const TAIL_BYTES = 2_000;

const fail = (code: McpErrorCode, message: string, next?: string) =>
  new ToolFailure({ code, message, ...(next ? { next } : {}) });

class ToolFailure extends Error {
  readonly body: McpToolError;
  constructor(body: McpToolError) {
    super(body.message);
    this.body = body;
  }
}

export function isToolName(name: unknown): name is AgentToolName {
  return typeof name === "string" && Object.hasOwn(AGENT_TOOLS, name);
}

export async function callTool(
  e: McpEngine,
  name: AgentToolName,
  rawArgs: unknown,
  ctx: CallContext,
): Promise<ToolResult> {
  try {
    if (!ctx.cred.canDelegate && DELEGATE_ONLY.includes(name)) {
      throw fail("depth_limit", "You are at the maximum depth and can't delegate.");
    }
    if (ctx.cred.chat && PROJECT_ONLY.includes(name)) throw fail("refused", CHAT_REFUSAL);
    const parsed = AGENT_TOOLS[name].input.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      throw fail("refused", `Invalid arguments: ${parsed.error.issues.map(issueText).join("; ")}`);
    }
    const out = await run(e, name, parsed.data as never, ctx);
    const text = JSON.stringify(out);
    return { content: [{ type: "text", text }], structuredContent: out as Record<string, unknown> };
  } catch (err) {
    const body = errorBody(err, ctx, name);
    return { content: [{ type: "text", text: JSON.stringify(body) }], isError: true };
  }
}

function issueText(i: { path: PropertyKey[]; message: string }): string {
  return i.path.length ? `${i.path.map(String).join(".")}: ${i.message}` : i.message;
}

function errorBody(err: unknown, ctx: CallContext, name: string): McpToolError {
  if (err instanceof ToolFailure) return err.body;
  const te = err as { name?: string; code?: McpErrorCode; message?: string; next?: string };
  if (te?.name === "ToolError" && te.code) {
    return { code: te.code, message: te.message ?? "", ...(te.next ? { next: te.next } : {}) };
  }
  ctx.log(`mcp: ${name} failed: ${(err as Error)?.stack ?? String(err)}`);
  return { code: "internal", message: "The engine couldn't complete this call." };
}

const callerOf = (c: Credential): engine.AgentCaller => ({
  threadId: c.threadId,
  generation: c.generation,
  depth: c.depth,
  maxDepth: c.maxDepth,
  ceiling: c.ceiling,
});

// biome-ignore lint/suspicious/noExplicitAny: each branch gets its own tool's parsed input.
async function run(e: McpEngine, name: AgentToolName, a: any, ctx: CallContext): Promise<unknown> {
  const c = callerOf(ctx.cred);
  switch (name) {
    case "mythra_delegate_targets":
      return e.agent.targets(c, a);
    case "mythra_delegate":
      return e.agent.delegate(c, a, { callId: randomUUID(), signal: ctx.signal });
    case "mythra_task_status":
      return e.agent.taskStatus(c, a, ctx.signal);
    case "mythra_task_cancel":
      return e.agent.taskCancel(c, a);
    case "mythra_thread_send":
      return e.agent.threadSend(c, a, { callId: randomUUID() });
    case "mythra_thread_read":
      return e.agent.threadRead(c, a);
    case "mythra_report":
      return e.agent.report(c, a);
    case "mythra_show":
      return e.agent.show(c, a);
    case "mythra_thread_launch":
      return e.agent.threadLaunch(c, a, { callId: randomUUID() });
    case "mythra_followup_create":
      return e.agent.followUpCreate(c, a, { callId: randomUUID() });
    case "mythra_followup_list":
      return e.agent.followUpList(c, a);
    case "mythra_followup_cancel":
      return e.agent.followUpCancel(c, a);
    case "mythra_run_start":
      return runStart(e, c);
    case "mythra_run_stop":
      return runStop(e, c, a);
    case "mythra_run_read":
      return runRead(e, c, a);
    case "mythra_checks_run":
      return checksRun(e, c, a);
    case "mythra_checks_status":
      return checksStatus(e, c, a);
    case "mythra_request_answer":
      return requestAnswer(e, c, a);
  }
}

// ── A parent answering its child's request (decisions/0006) ─────────────────────────────────────

async function requestAnswer(e: McpEngine, c: engine.AgentCaller, a: RequestAnswerArgs) {
  const p = await e.agent.prepareAnswer(c, a);
  // Scoped to this one command: the handler only lets it claim this thread's children's requests.
  const principal: Principal = {
    id: `agent:${c.threadId}`,
    kind: "agent",
    scopes: ["answer"],
    agent: { threadId: c.threadId, turnId: p.turnId },
  };
  await command(
    e,
    principal,
    "request.answer",
    { requestId: p.requestId, answer: p.answer },
    p.rev,
  );
  await e.agent.requestAnswered(p.requestId);
  return {
    requestId: p.requestId,
    taskId: p.taskId,
    childThreadId: p.childThreadId,
    kind: p.kind,
    decision: p.decided,
    next: "The child continues. Its result wakes you; don't poll.",
  };
}

// ── Run and checks: engine commands as the agent principal ────────────────────────────────────

async function principalFor(e: McpEngine, c: engine.AgentCaller): Promise<Principal> {
  const { turnId } = await e.agent.activeRun(c);
  return {
    id: `agent:${c.threadId}`,
    kind: "agent",
    scopes: AGENT_SCOPES,
    agent: { threadId: c.threadId, turnId },
  };
}

async function command<T>(
  e: McpEngine,
  p: Principal,
  method: string,
  args: object,
  expectRev?: number,
): Promise<T> {
  // A fresh command id per tool call: a write is sent once and never replayed (PLAN §2).
  const cmd = { id: randomUUID(), ...(expectRev === undefined ? {} : { expectRev }) };
  const r = await e.dispatch(p, { method, params: { cmd, args } });
  if (!r.ok) throw fromRpc(r.error);
  return (r.result as { result: T }).result;
}

async function query<T>(e: McpEngine, p: Principal, method: string, params: object): Promise<T> {
  const r = await e.dispatch(p, { method, params });
  if (!r.ok) throw fromRpc(r.error);
  return r.result as T;
}

function fromRpc(err: RpcError): ToolFailure {
  const map: Record<string, McpErrorCode> = {
    NOT_FOUND: "not_found",
    INVALID_STATE: "invalid_state",
    CAPABILITY_UNSUPPORTED: "unsupported",
    METHOD_NOT_FOUND: "unsupported",
    FORBIDDEN: "refused",
    ENGINE_DRAINING: "refused",
    REQUEST_ALREADY_CLAIMED: "invalid_state",
    REQUEST_EXPIRED: "invalid_state",
    REVISION_CONFLICT: "invalid_state",
  };
  return fail(map[err.data.code] ?? "refused", err.message);
}

async function runSessions(e: McpEngine, threadId: string): Promise<RunSession[]> {
  const s = (await e.snapshot("thread", { threadId })).snapshot as { runSessions?: RunSession[] };
  return s.runSessions ?? [];
}

async function findRun(e: McpEngine, threadId: string, id?: string): Promise<RunSession> {
  const all = await runSessions(e, threadId);
  const found = id
    ? all.find((r) => r.id === id)
    : (all.find((r) => !TERMINAL_RUN.has(r.status)) ?? all.at(-1));
  if (!found)
    throw fail("not_found", id ? `No Run ${id} on this thread.` : "This thread has no Run.");
  return found;
}

async function runStart(e: McpEngine, c: engine.AgentCaller) {
  const p = await principalFor(e, c);
  const r = await command<{ runSessionId: string }>(e, p, "runSession.start", {
    threadId: c.threadId,
  });
  const session = (await runSessions(e, c.threadId)).find((s) => s.id === r.runSessionId);
  const status = session?.status ?? "preparing";
  const next =
    status === "awaitingApproval"
      ? "The user must approve this Run in Mythra. Check later with mythra_run_read."
      : "Read its output with mythra_run_read.";
  return { runSessionId: r.runSessionId, status, next };
}

async function runStop(e: McpEngine, c: engine.AgentCaller, a: { runSessionId?: string }) {
  const p = await principalFor(e, c);
  const run = await findRun(e, c.threadId, a.runSessionId);
  await command(e, p, "runSession.stop", { runSessionId: run.id });
  return {};
}

async function runRead(
  e: McpEngine,
  c: engine.AgentCaller,
  a: { runSessionId?: string; offset?: number; maxBytes: number },
) {
  const p = await principalFor(e, c);
  const run = await findRun(e, c.threadId, a.runSessionId);
  const page = await readOutput(e, p, run.outputId, a.offset, a.maxBytes);
  return {
    runSessionId: run.id,
    status: run.status,
    exitCode: run.exitCode ?? null,
    ...page,
    eof: page.eof && TERMINAL_RUN.has(run.status),
    links: run.links.map((l) => ({ kind: l.kind, target: l.target })),
  };
}

/** A page of output; without `offset`, the newest `maxBytes` (from the output topic's tail). */
async function readOutput(
  e: McpEngine,
  p: Principal,
  outputId: string,
  offset: number | undefined,
  maxBytes: number,
) {
  if (offset !== undefined) {
    const r = await query<{ data: string; offset: number; eof: boolean }>(e, p, "output.read", {
      outputId,
      offset,
      length: maxBytes,
    });
    return {
      output: r.data,
      offset: r.offset,
      nextOffset: r.offset + Buffer.byteLength(r.data),
      eof: r.eof,
    };
  }
  const s = (await e.snapshot("output", { outputId })).snapshot as {
    tail: string;
    tailOffset: number;
  };
  const bytes = Buffer.from(s.tail, "utf8");
  const from = Math.max(0, bytes.length - maxBytes);
  const end = s.tailOffset + bytes.length;
  return {
    output: bytes.subarray(from).toString("utf8"),
    offset: s.tailOffset + from,
    nextOffset: end,
    eof: true,
  };
}

async function checksRun(e: McpEngine, c: engine.AgentCaller, a: { checkIds?: string[] }) {
  const p = await principalFor(e, c);
  const args = { threadId: c.threadId, ...(a.checkIds ? { checkIds: a.checkIds } : {}) };
  const r = await command<{ checkRunIds: string[] }>(e, p, "checks.run", args);
  return { checkRunIds: r.checkRunIds, next: "Read results with mythra_checks_status." };
}

async function checksStatus(e: McpEngine, c: engine.AgentCaller, a: { checkRunIds: string[] }) {
  const p = await principalFor(e, c);
  const checkRuns = [];
  for (const id of a.checkRunIds) {
    const { checkRun } = await query<{
      checkRun: {
        id: string;
        threadId: string;
        status: string;
        exitCode?: number;
        outputId: string;
      };
    }>(e, p, "checkRun.get", { checkRunId: id });
    if (checkRun.threadId !== c.threadId)
      throw fail("not_found", `No check run ${id} on this thread.`);
    const tail = await readOutput(e, p, checkRun.outputId, undefined, TAIL_BYTES).catch(() => null);
    checkRuns.push({
      checkRunId: checkRun.id,
      status: checkRun.status,
      exitCode: checkRun.exitCode ?? null,
      outputTail: tail?.output ?? "",
    });
  }
  return { checkRuns };
}
