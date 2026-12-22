// Managed sub-agent, live: a Claude parent delegates a trivial task to a Codex child through the
// `/mcp` tools, and the child's result comes back to the parent.
import { until } from "../testing/engine-process.ts";
import { assistantText, CLAUDE, CODEX, itemsOf, state, summarize, turnOf } from "./drive.ts";
import { type Ctx, check, newThread } from "./steps.ts";

const ENDED = ["completed", "failed", "interrupted", "cancelled", "abandoned", "unresolved"];

export async function delegateToCodex(x: Ctx): Promise<void> {
  const r = await newThread(
    x,
    CLAUDE,
    `Call the mythra_delegate tool once with target {"providerId":"codex","model":"${CODEX.model}","effort":"low"}, mode "wait", and task "Reply with exactly: CHILD-OK. Do not run any commands." Then reply with the child's answer and nothing else.`,
    "delegate",
  );
  const child = await until(
    () => [...state(x.c).entities.childTask.values()].find((t) => t.parentThreadId === r.threadId),
    120_000,
    "a child task",
  );
  x.log(`delegate: child ${child.id} on ${child.provider}/${child.model}, status ${child.status}`);
  const done = await until(
    () => {
      const t = state(x.c).entities.childTask.get(child.id);
      return t &&
        ["completed", "failed", "cancelled", "interrupted", "launchDenied"].includes(
          String(t.status),
        )
        ? t
        : null;
    },
    240_000,
    "the child task to end",
  );
  x.log(
    `delegate: child ${done.status}, result ${JSON.stringify(done.result?.summary ?? null)}, delivery ${done.delivery}`,
  );
  check(done.status === "completed", "the child completed");
  // The parent ends its turn (or a wake turn runs) with the child's answer.
  await until(
    () =>
      [...state(x.c).entities.turn.values()]
        .filter((t) => t.threadId === r.threadId)
        .every((t) => ENDED.includes(String(t.status))) &&
      /CHILD-OK/.test(assistantText(x.c, r.threadId)),
    240_000,
    "the parent to report the child's answer",
  );
  x.log(`delegate: parent\n${summarize(x.c, r.threadId)}`);
}

/**
 * A user asking a small model for a sub-agent, in their own words: it starts one through Mythra, on
 * its own provider and model, and none by itself. (Told to use Claude Code's own tool for this,
 * Haiku did, and the sub-agent never showed.) quirk: CLAUDE-081
 */
export async function askForSubagent(x: Ctx): Promise<void> {
  const text = "Spin up a sub agent to find out how many files are in this folder.";
  const r = await newThread(x, CLAUDE, text, "ask for a sub-agent");
  const child = await until(
    () => {
      const t = [...state(x.c).entities.childTask.values()].find(
        (c) => c.parentThreadId === r.threadId,
      );
      if (t) return t;
      const turn = turnOf(x.c, r.turnId);
      return turn && ENDED.includes(String(turn.status)) ? "none" : null;
    },
    120_000,
    "a sub-agent",
  );
  x.log(`ask: parent\n${summarize(x.c, r.threadId)}`);
  check(child !== "none", "Haiku started a sub-agent through Mythra");
  x.log(`ask: ${child.id} "${child.title}" on ${child.provider}/${child.model}`);
  check(
    child.provider === "claude" && child.model === CLAUDE.model,
    "it runs on the parent's model",
  );
  const own = itemsOf(x.c, r.threadId).filter((i) => i.type === "tool" && i.tool === "subagent");
  check(own.length === 0, "Claude Code started none itself");
  await until(
    () =>
      ["delivered", "acknowledged"].includes(
        String(state(x.c).entities.childTask.get(child.id)?.delivery),
      ) &&
      [...state(x.c).entities.turn.values()]
        .filter((t) => t.threadId === r.threadId)
        .every((t) => ENDED.includes(String(t.status))),
    240_000,
    "the sub-agent's result to reach its parent",
  );
  x.log(`ask: at the end\n${summarize(x.c, r.threadId)}`);
}
