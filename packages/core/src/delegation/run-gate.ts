// What an agent may do with the project's Run button (lifecycle.md §7 S2, I-S4). With full access it
// starts, stops and saves Run commands by itself; at any other level the user approves each act, or
// lets the thread's agent start and stop from now on. Saving always asks: a saved command is one the
// user, or the agent under that grant, starts later without seeing it again.
import type { Request, RequestPrompt, TurnId } from "@mythra/protocol";
import { loadRequest, loadThread, parseDocs } from "../engine/rows.ts";
import { narrower } from "./access.ts";
import { type AgentCaller, type DelegationCtx, requireRun, ToolError } from "./context.ts";

const WAIT_MS = 45_000;

export type RunAct = Extract<RequestPrompt, { kind: "runControl" }>;

/**
 * `go`: do `act` now, once. `waiting`: the user hasn't answered; call again with the id. The act is
 * the one the user saw, never what a later call says.
 */
export type RunGate =
  | { status: "go"; act: RunAct }
  | { status: "waiting"; requestId: string }
  | { status: "declined"; answered: boolean };

export type RunGateAsk = { act: RunAct } | { requestId: string };

async function grantedForThread(ctx: DelegationCtx, threadId: string): Promise<boolean> {
  const rows = await ctx.core.store.all(
    "SELECT doc FROM requests WHERE thread_id = ? AND kind = 'runControl' AND state = 'answered'",
    [threadId],
  );
  return parseDocs<Request>(rows).some((r) => {
    const a = r.claim?.answer;
    return a?.kind === "runControl" && a.approve && a.remember === "thread";
  });
}

export function createRunGate(ctx: DelegationCtx) {
  /** Approvals already acted on: each is good for one act, in the run that asked. */
  const used = new Set<string>();

  async function open(c: AgentCaller, turnId: TurnId, act: RunAct): Promise<string> {
    const id = await ctx.core.actor(c.threadId).runner.ask(turnId, act);
    if (!id) throw new ToolError("parent_not_active", "Your turn ended before you could ask.");
    return id;
  }

  return async (c: AgentCaller, a: RunGateAsk, signal?: AbortSignal): Promise<RunGate> => {
    const turn = await requireRun(ctx, c);
    let id: string;
    if ("act" in a) {
      const access = narrower(c.ceiling, turn.binding.accessLevel);
      if (access === "full") return { status: "go", act: a.act };
      const thread = await loadThread(ctx.core.store, c.threadId);
      if (thread?.lineage.kind === "child") {
        throw new ToolError(
          "refused",
          "A sub-agent without full access can't use the Run button.",
          "Tell the agent that started you what to run or save.",
        );
      }
      if (a.act.action !== "save" && (await grantedForThread(ctx, c.threadId))) {
        return { status: "go", act: a.act };
      }
      id = await open(c, turn.id, a.act);
    } else id = a.requestId;

    const load = async () => {
      const r = await loadRequest(ctx.core.store, id);
      if (r?.turnId !== turn.id || r.prompt.kind !== "runControl" || used.has(id)) {
        throw new ToolError("not_found", `No approval ${id} of yours is waiting.`);
      }
      return { request: r, act: r.prompt };
    };
    let { request, act } = await load();
    if (request.state === "open") {
      await ctx.core.actor(c.threadId).runner.asked(request.id, WAIT_MS, signal);
      ({ request, act } = await load());
    }
    if (request.state === "open") return { status: "waiting", requestId: id };
    const answer = request.claim?.answer;
    if (answer?.kind !== "runControl" || !answer.approve) {
      return { status: "declined", answered: answer !== undefined };
    }
    used.add(id);
    return { status: "go", act };
  };
}
