// Delegation targets (subagents.md §2.3 `mythra_delegate_targets`, §8 F1/F2): which providers and
// models a child can run on, what bills them, and the project's allowed-target list.
import {
  type Billing,
  type ModelInfo,
  overBudgetText,
  type ProjectId,
  ProviderId,
  type ProviderInfo,
  type SubagentLimits,
  type Thread,
  type ThreadId,
} from "@mythra/protocol";
import {
  accessToMcp,
  billingToMcp,
  type DelegateArgs,
  type DelegateTargets,
} from "@mythra/protocol/mcp";
import type { EngineCore } from "../engine/core.ts";
import { ToolError } from "./context.ts";

const NEXT = "Call mythra_delegate_targets to see what is available.";

export interface ResolvedTarget {
  provider: ProviderId;
  model: string;
  effort: string | null;
  /** The efforts this model takes. */
  efforts: readonly string[];
  info: ProviderInfo;
}

async function modelsOf(core: EngineCore, provider: ProviderId): Promise<ModelInfo[]> {
  try {
    return (await core.ports.providers.models?.(provider)) ?? [];
  } catch {
    return [];
  }
}

function allowed(limits: SubagentLimits, provider: ProviderId, model: string): boolean {
  if (limits.allowedTargets === "any") return true;
  return limits.allowedTargets.some(
    (t) => t.provider === provider && (t.model === undefined || t.model === model),
  );
}

export async function resolveTarget(
  core: EngineCore,
  parent: Thread,
  t: NonNullable<DelegateArgs["target"]>,
  limits: SubagentLimits,
): Promise<ResolvedTarget> {
  const parsed = ProviderId.safeParse(t.providerId ?? parent.binding.provider);
  if (!parsed.success) {
    throw new ToolError("target_unavailable", `Unknown provider ${t.providerId}.`, NEXT);
  }
  const provider = parsed.data;
  const info = core.ports.providers.info(provider);
  if (info?.status === "billingAmbiguous") {
    throw new ToolError(
      "billing_ambiguous",
      `${provider} has an ambiguous billing source; Mythra never launches it.`,
    );
  }
  if (info?.status !== "ready") {
    throw new ToolError(
      "target_unavailable",
      `${provider} isn't available (${info?.status ?? "not installed"}).`,
      NEXT,
    );
  }
  const models = await modelsOf(core, provider);
  const fallback =
    provider === parent.binding.provider
      ? parent.binding.model
      : (models.find((m) => m.default)?.id ?? models[0]?.id);
  const model = t.model ?? fallback;
  if (!model || (models.length > 0 && t.model && !models.some((m) => m.id === t.model))) {
    throw new ToolError("target_unavailable", `${provider} has no model ${t.model ?? ""}.`, NEXT);
  }
  if (!allowed(limits, provider, model)) {
    throw new ToolError(
      "target_unavailable",
      `This project's settings don't allow ${provider} · ${model} as a sub-agent.`,
      NEXT,
    );
  }
  // An effort the provider doesn't list is dropped, never passed through (project-config).
  const efforts = info.capabilities.efforts;
  const effort = t.effort && efforts?.includes(t.effort) ? t.effort : null;
  const levels = models.find((m) => m.id === model)?.efforts ?? efforts ?? [];
  return { provider, model, effort, efforts: levels, info };
}

/**
 * M3.15: a reached API-key budget refuses an agent's new paid run (a launch, or a send that would
 * start a run on an idle thread), as Q1b/Q7 hold a new paid turn (subagents.md §5, F23:
 * `spending_limit` naming the budget). Anything not billed to an API key is never refused.
 * `threadId` is the thread whose own thread budget applies: the launcher's for a launch (the new
 * thread has none yet), the target's for a send.
 */
export function refuseOverBudget(
  core: EngineCore,
  run: { billing: Billing; provider: string },
  threadId: ThreadId,
): void {
  if (run.billing !== "apiKey") return;
  const budgetId =
    core.ports.features.usage.reachedBudgetId?.({ billing: run.billing, threadId }) ?? null;
  if (budgetId === null) return;
  throw new ToolError(
    "spending_limit",
    `New paid turns are paused: spending limit ${budgetId} is reached, and ${run.provider} bills an API key.`,
    "Use a subscription target, or ask the user to raise the limit.",
    { budgetId },
  );
}

/**
 * M4.6: a child's own worktree isn't made when it would go over the disk budget the user set (its
 * size guessed from the project's other worktrees). The user can free space or raise the budget.
 */
export async function refuseOverDiskBudget(core: EngineCore, projectId: ProjectId): Promise<void> {
  const over = await core.ports.features.disk.overBudget?.({ projectId, count: 1 });
  if (!over) return;
  throw new ToolError(
    "disk_budget",
    `${overBudgetText(over)} The user can free space or raise the budget in the Inbox.`,
    'Use isolation:"shared": the child works in the same folder.',
  );
}

export async function listTargets(
  core: EngineCore,
  search: string | undefined,
  limits: SubagentLimits,
): Promise<DelegateTargets["providers"]> {
  const out: DelegateTargets["providers"] = [];
  const q = search?.toLowerCase();
  for (const provider of ProviderId.options) {
    const info = core.ports.providers.info(provider);
    if (!info) continue;
    const ready = info.status === "ready";
    let models = ready ? await modelsOf(core, provider) : [];
    models = models.filter((m) => allowed(limits, provider, m.id));
    if (q) models = models.filter((m) => `${m.id} ${m.label}`.toLowerCase().includes(q));
    else models = models.slice(0, 8);
    out.push({
      providerId: provider,
      kind: provider,
      displayName: `${provider}${info.version ? ` ${info.version}` : ""}`,
      available: ready,
      unavailableReason: ready ? null : info.status,
      billing: { source: billingToMcp(info.auth.billing), label: info.auth.label },
      permissionModes: [
        ...new Set(info.capabilities.permissionModes.map((m) => accessToMcp(m.level))),
      ],
      models: models.map((m) => ({
        id: m.id,
        label: m.label,
        ...(m.default ? { default: true } : {}),
        ...(m.efforts ? { efforts: m.efforts } : {}),
      })),
    });
  }
  return out;
}
