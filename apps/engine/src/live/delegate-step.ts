// Managed sub-agent, live: a Claude parent delegates a trivial task to a Codex child through the
// `/mcp` tools, and the child's result comes back to the parent.
import { until } from "../testing/engine-process.ts";
import { assistantText, CLAUDE, CODEX, state, summarize } from "./drive.ts";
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
