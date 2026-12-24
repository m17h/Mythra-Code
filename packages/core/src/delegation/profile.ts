// What a provider session's `/mcp` credential binds (subagents.md §2.1): the thread, the session's
// runtime generation, the thread's depth, the project's maximum depth, the access ceiling and
// whether the thread is a chat (no project tools).
import type { SubagentLimits } from "@mythra/protocol";
import { isChats } from "../engine/chats.ts";
import type { ActorIo } from "../engine/io.ts";
import type { AgentConfigPort, AgentSessionProfile } from "../engine/ports.ts";
import type { ThreadView } from "../engine/view.ts";

/**
 * subagents.md §6 defaults, used when no project config port is wired (tests). One level, like T3
 * Code (decisions/0008): a child can't delegate.
 */
export const DEFAULT_LIMITS: SubagentLimits = {
  maxDepth: 1,
  // How many work at once is the user's setting, with a queue (slots.ts).
  maxLaunchesPerRun: 50,
  allowedTargets: "any",
  // decisions/0006 §5: launch and show the cost source; spending limits still refuse at the budget.
  paidLaunch: "notify",
};

export async function limitsFor(
  config: AgentConfigPort | undefined,
  projectId: string,
): Promise<SubagentLimits> {
  if (!config) return DEFAULT_LIMITS;
  try {
    const limits = await config.subagents(projectId);
    // decisions/0008: one level, enforced. A project config can lower the depth, never raise it.
    return { ...limits, maxDepth: Math.min(limits.maxDepth, DEFAULT_LIMITS.maxDepth) };
  } catch {
    // An unreadable config never widens anything, and the user's own limits may be below the
    // defaults: no sub-agents until it reads again.
    return { ...DEFAULT_LIMITS, maxDepth: 0 };
  }
}

export async function sessionProfile(
  io: ActorIo,
  v: ThreadView,
  generation: number,
): Promise<AgentSessionProfile> {
  const row = await io.store.get<{ depth: number }>("SELECT depth FROM threads WHERE id = ?", [
    v.thread.id,
  ]);
  const limits = await limitsFor(io.ports.agentConfig, v.project.id);
  const { provider } = v.thread.binding;
  return {
    threadId: v.thread.id,
    provider,
    generation,
    depth: Number(row?.depth ?? 0),
    maxDepth: limits.maxDepth,
    ceiling: v.thread.binding.accessLevel,
    ...(isChats(v.project) ? { chat: true } : {}),
    ...(io.ports.providers.info(provider)?.capabilities.mythraAsk ? { asks: true } : {}),
  };
}
