// mythra_ask: an agent's question to the user (or, from a sub-agent, to its parent agent), for
// providers whose own question tool can't be relied on. The engine raises the request itself, on the
// caller's running turn, and answers it itself: `Runner.respond` has no provider to hand it to. A
// call waits at most WAIT_MS, because some MCP clients give up on a call after a minute
// (quirk: CURSOR-027); the question stays open and the agent calls again with its id.
import type { Request, RequestPrompt } from "@mythra/protocol";
import type { AskArgs, AskOutcome } from "@mythra/protocol/mcp";
import { loadRequest } from "../engine/rows.ts";
import { type AgentCaller, type DelegationCtx, requireRun, ToolError } from "./context.ts";

const WAIT_MS = 45_000;

type QuestionPrompt = Extract<RequestPrompt, { kind: "question" }>;

function promptOf(questions: NonNullable<AskArgs["questions"]>): QuestionPrompt {
  return {
    kind: "question",
    questions: questions.map((q, i) => ({
      id: `q${i}`,
      text: q.question,
      ...(q.header ? { header: q.header } : {}),
      ...(q.options.length
        ? {
            options: q.options.map((o, j) => ({
              id: `o${j}`,
              label: o.label,
              ...(o.description ? { description: o.description } : {}),
            })),
          }
        : {}),
      multiSelect: q.multiSelect,
      allowText: true,
    })),
  };
}

function outcomeOf(r: Request): AskOutcome {
  const answer = r.claim?.answer;
  if (answer?.kind === "question" && r.prompt.kind === "question") {
    if (answer.answers.length === 0) {
      const next = "The user skipped it. Go on with your best judgement and say what you assumed.";
      return { requestId: r.id, status: "skipped", next };
    }
    const given = new Map(answer.answers.map((a) => [a.questionId, a]));
    const answers = r.prompt.questions.map((q) => {
      const a = given.get(q.id);
      const labels = (q.options ?? []).filter((o) => a?.optionIds.includes(o.id));
      return {
        question: q.text,
        answers: [...labels.map((o) => o.label), ...(a?.text ? [a.text] : [])],
      };
    });
    return { requestId: r.id, status: "answered", answers };
  }
  if (r.state === "open") {
    return {
      requestId: r.id,
      status: "waiting",
      next: "No answer yet; the question is still in front of the user. Call mythra_ask with this requestId to keep waiting. Don't ask again, and don't end your turn: that closes the question.",
    };
  }
  return { requestId: r.id, status: "closed", next: "The question closed without an answer." };
}

export async function ask(
  ctx: DelegationCtx,
  c: AgentCaller,
  a: AskArgs,
  signal?: AbortSignal,
): Promise<AskOutcome> {
  const turn = await requireRun(ctx, c);
  const { runner } = ctx.core.actor(c.threadId);
  let id = a.requestId;
  if (a.questions) {
    const opened = await runner.ask(turn.id, promptOf(a.questions));
    if (!opened) {
      throw new ToolError("parent_not_active", "Your turn ended before the question arrived.");
    }
    id = opened;
  }
  const load = async () => {
    const r = id ? await loadRequest(ctx.core.store, id) : null;
    // Only this thread's own questions exist for it.
    if (r?.threadId !== c.threadId || r.kind !== "question") {
      throw new ToolError("not_found", `No question ${id} of yours.`);
    }
    return r;
  };
  const before = await load();
  if (before.state !== "open") return outcomeOf(before);
  await runner.asked(before.id, WAIT_MS, signal);
  return outcomeOf(await load());
}
