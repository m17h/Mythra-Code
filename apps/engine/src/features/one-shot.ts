// What the engine's own small model calls share (a generated title, Find run command): a throwaway
// read-only session, and the usage row for what it spent.
import { randomUUID } from "node:crypto";
import { type engine, insertRow } from "@mythra/core";
import type { Billing, ProjectId, ProviderId, ThreadId } from "@mythra/protocol";
import type { TokenUsage } from "@mythra/provider-kit";
import type { Attached } from "./base.ts";

export async function openOneShot(
  a: Attached,
  o: { provider: ProviderId; model: string; permissionMode: string; cwd: string },
): Promise<engine.OpenedSession["session"]> {
  const opened = await a.host.ports.providers.open({
    ...o,
    effort: null,
    // A throwaway session with no thread: no runtime generation and no `/mcp` tools, and
    // ephemeral, so it never lands in the user's own provider history.
    generation: 0,
    ephemeral: true,
    onSessionEvent: () => {},
  });
  return opened.session;
}

export async function recordOneShot(
  a: Attached,
  by: {
    provider: ProviderId;
    model: string;
    billing: Billing;
    projectId: ProjectId;
    threadId?: ThreadId;
  },
  u: TokenUsage,
  recorded: () => void,
): Promise<void> {
  await a.write((tx, at) => {
    tx.write(
      insertRow("usage_records", {
        id: randomUUID(),
        at,
        day: at.slice(0, 10),
        provider: by.provider,
        model: by.model,
        billing: by.billing,
        project_id: by.projectId,
        ...(by.threadId ? { thread_id: by.threadId } : {}),
        input_tokens: u.inputTokens,
        output_tokens: u.outputTokens,
        cached_input_tokens: u.cachedInputTokens,
        reasoning_tokens: u.reasoningTokens ?? null,
        estimated_cost_usd: u.costUsdHint,
      }),
    );
    tx.afterCommit(recorded);
  });
}
