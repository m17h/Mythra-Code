// Delegation targets (subagents.md §2.3 `mythra_delegate_targets`, §8 F1/F2): which providers and
// models a child can run on, what bills them, and the project's allowed-target list.
import {
  type ModelInfo,
  ProviderId,
  type ProviderInfo,
  type SubagentLimits,
  type Thread,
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
  return { provider, model, effort, info };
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
