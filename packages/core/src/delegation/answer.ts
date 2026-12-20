// mythra_request_answer (decisions/0006, subagents.md §4.5): a parent agent answers its own
// children's approvals and questions. The answer goes through the same claim-once `request.answer`
// command the UI sends; the `/mcp` layer dispatches it as the agent principal, and the handler
// checks again (R10). This prepares the answer and refuses what the parent may not give.
import type { RequestAnswer, RequestId, TurnId } from "@mythra/protocol";
import type { RequestAnswerArgs } from "@mythra/protocol/mcp";
import { loadRequest, loadThread } from "../engine/rows.ts";
import { answerRefusal, narrower } from "./access.ts";
import { loadRoute, type RouteRow } from "./child-requests.ts";
import { type AgentCaller, type DelegationCtx, requireRun, ToolError } from "./context.ts";
import { answerFor, type Decided } from "./request-views.ts";

export interface PreparedAnswer {
  requestId: RequestId;
  /** The revision the answer is a compare-and-set against. */
  rev: number;
  answer: RequestAnswer;
  decided: Decided;
  kind: "approval" | "question";
  taskId: string;
  childThreadId: string;
  /** The parent's running turn: the agent principal names it. */
  turnId: TurnId;
}

export async function prepareAnswer(
  ctx: DelegationCtx,
  c: AgentCaller,
  a: RequestAnswerArgs,
): Promise<PreparedAnswer> {
  const { store } = ctx.core;
  const run = await requireRun(ctx, c);
  const row = await loadRoute(store, a.requestId);
  const req = row?.parent_thread_id === c.threadId ? await loadRequest(store, a.requestId) : null;
  // A sibling's, another parent's or another thread's request doesn't exist for this caller.
  if (!row || !req || (req.kind !== "approval" && req.kind !== "question")) {
    throw new ToolError("not_found", `No request ${a.requestId} from your sub-agents.`);
  }
  if (req.state !== "open") throw new ToolError("invalid_state", closedMessage(row, req.claim?.by));
  const { answer, decided } = answerFor(req, a);
  const child = await loadThread(store, row.child_thread_id);
  const ceiling = narrower(c.ceiling, run.binding.accessLevel);
  const why = answerRefusal(ceiling, child?.binding.accessLevel ?? "full", req, answer);
  if (why) throw new ToolError("outside_ceiling", why, "Deny it, or re-brief the child.");
  return {
    requestId: req.id,
    rev: req.rev,
    answer,
    decided,
    kind: req.kind,
    taskId: row.task_id,
    childThreadId: row.child_thread_id,
    turnId: run.id,
  };
}

function closedMessage(row: RouteRow, by: string | undefined): string {
  if (row.outcome === "denied") return `Mythra already denied it: ${row.reason ?? "no reason"}`;
  if (by) return `It was already answered (by ${by === "engine" ? "Mythra" : by}).`;
  return "It's no longer open: the child's turn ended or the provider withdrew it.";
}
