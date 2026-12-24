// The `/mcp` tool handlers (subagents.md §2.3, PLAN M3.5). Delegation and `mythra_report` go to
// the engine's agent API; Run (run-tools.ts) and a parent's answer to its child's request go through the
// same commands the UI sends, as the agent principal, so the engine applies its own rules
// (lifecycle.md S2, R10). Every call runs once: a failure comes back as a tool error and nothing
// is retried (PLAN §2).
import { randomUUID } from "node:crypto";
import type { engine } from "@mythra/core";
import type { Principal } from "@mythra/protocol";
import {
  AGENT_TOOLS,
  type AgentToolName,
  type McpErrorCode,
  type McpToolError,
  type RequestAnswerArgs,
  type ShowArgs,
} from "@mythra/protocol/mcp";
import { ASK_REFUSAL, CHAT_REFUSAL, DELEGATE_ONLY, PROJECT_ONLY } from "./descriptions.ts";
import { command, fail, type McpEngine, ToolFailure } from "./engine-calls.ts";
import type { Credential } from "./registry.ts";
import { runCommands, runRead, runStart, runStop } from "./run-tools.ts";

export interface ToolResult {
  content: (
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: "image/png" }
  )[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface CallContext {
  cred: Credential;
  signal: AbortSignal;
  log: (msg: string) => void;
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
    if (ctx.cred.depth > 0 && name === "mythra_thread_find") {
      throw fail("outside_subtree", "Only the agent the user talks to can look through threads.");
    }
    if (ctx.cred.chat && PROJECT_ONLY.includes(name)) throw fail("refused", CHAT_REFUSAL);
    if (!ctx.cred.asks && name === "mythra_ask") throw fail("unsupported", ASK_REFUSAL);
    const parsed = AGENT_TOOLS[name].input.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      throw fail("refused", `Invalid arguments: ${parsed.error.issues.map(issueText).join("; ")}`);
    }
    if (name === "mythra_show") return await showResult(e, parsed.data as ShowArgs, ctx);
    const out = await run(e, name, parsed.data as never, ctx);
    const text = JSON.stringify(out);
    return { content: [{ type: "text", text }], structuredContent: out as Record<string, unknown> };
  } catch (err) {
    const body = errorBody(err, ctx, name);
    return { content: [{ type: "text", text: JSON.stringify(body) }], isError: true };
  }
}

/** With `check`, the picture goes beside the text. Then there's no `structuredContent`: a client may show
 * its model that one alone, and the picture would be lost. */
async function showResult(e: McpEngine, a: ShowArgs, ctx: CallContext): Promise<ToolResult> {
  const { result, pngBase64 } = await e.agent.show(callerOf(ctx.cred), a);
  const text = { type: "text" as const, text: JSON.stringify(result) };
  if (!pngBase64) return { content: [text], structuredContent: result };
  return { content: [text, { type: "image", data: pngBase64, mimeType: "image/png" }] };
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

async function run(
  e: McpEngine,
  name: Exclude<AgentToolName, "mythra_show">,
  // biome-ignore lint/suspicious/noExplicitAny: each branch gets its own tool's parsed input.
  a: any,
  ctx: CallContext,
): Promise<unknown> {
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
    case "mythra_thread_find":
      return e.agent.threadFind(c, a);
    case "mythra_report":
      return e.agent.report(c, a);
    case "mythra_ask":
      return e.agent.ask(c, a, ctx.signal);
    case "mythra_thread_launch":
      return e.agent.threadLaunch(c, a, { callId: randomUUID() });
    case "mythra_followup_create":
      return e.agent.followUpCreate(c, a, { callId: randomUUID() });
    case "mythra_followup_list":
      return e.agent.followUpList(c, a);
    case "mythra_followup_cancel":
      return e.agent.followUpCancel(c, a);
    case "mythra_run_commands":
      return runCommands(e, c, a, ctx.signal);
    case "mythra_run_start":
      return runStart(e, c, a, ctx.signal);
    case "mythra_run_stop":
      return runStop(e, c, a, ctx.signal);
    case "mythra_run_read":
      return runRead(e, c, a);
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
