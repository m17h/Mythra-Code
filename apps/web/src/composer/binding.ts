// What the composer's pickers offer, derived only from what the engine reports: a provider's
// capabilities (permission modes, efforts), its models, and the thread's binding. Never from a
// provider's name (AGENTS.md, "The UI reads provider capabilities").
import type { EntityOf } from "@mythra/client";
import type { AccessLevel, ModelInfo, PermissionMode } from "@mythra/protocol";

export type Provider = EntityOf<"provider">;
export type Model = ModelInfo;

const LEVELS: readonly AccessLevel[] = ["readOnly", "ask", "autoEdit", "full"];

export const ACCESS: Record<AccessLevel, { label: string; sub?: string }> = {
  readOnly: { label: "Read only" },
  ask: { label: "Ask first" },
  autoEdit: { label: "Edit files", sub: "asks before commands" },
  full: { label: "Full access", sub: "own worktree only" },
};

export function isLevel(value: unknown): value is AccessLevel {
  return LEVELS.includes(value as AccessLevel);
}

/** One choice per access level the provider offers, narrowest first. Unknown levels fail closed. */
export function accessChoices(
  modes: readonly EntityOf<"provider">["capabilities"]["permissionModes"][number][] | undefined,
): { level: AccessLevel; mode: PermissionMode }[] {
  const out: { level: AccessLevel; mode: PermissionMode }[] = [];
  for (const level of LEVELS) {
    const mode = modes?.find((m) => m.level === level);
    if (mode) out.push({ level, mode: { id: mode.id, label: mode.label, level } });
  }
  return out;
}

/** The provider's mode at `level`, or the widest one below it (a child never exceeds its parent). */
export function modeAtMost(
  modes: Provider["capabilities"]["permissionModes"] | undefined,
  level: AccessLevel,
): PermissionMode | undefined {
  const choices = accessChoices(modes);
  const limit = LEVELS.indexOf(level);
  return choices.filter((c) => LEVELS.indexOf(c.level) <= limit).at(-1)?.mode;
}

/** Efforts a model takes: its own list, else its provider's, else none (no effort control). */
export function effortsFor(model: Model | undefined, provider: Provider | undefined): string[] {
  const list = model?.efforts ?? provider?.capabilities.efforts ?? null;
  return Array.isArray(list) ? list.filter((e): e is string => typeof e === "string") : [];
}

export function effortLabel(effort: string): string {
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

/** The name the composer uses for the agent: its model's label ("Queue a message for Opus 5.5"). */
export function agentName(models: readonly Model[] | undefined, modelId: string | undefined) {
  if (!modelId) return "the agent";
  return models?.find((m) => m.id === modelId)?.label ?? modelId;
}

/** Group label for a provider's models: the account it bills ("Claude Max", "API key"). */
export function accountLabel(provider: Provider): string {
  return provider.auth.label || "Unknown account";
}

/** Why a provider's models can't be chosen right now, in words, or undefined when they can. */
export function unavailable(provider: Provider | undefined): string | undefined {
  if (!provider) return "This provider isn't available";
  switch (provider.status) {
    case "ready":
      return undefined;
    case "notInstalled":
      return "Not installed";
    case "tooOld":
      return `Needs version ${provider.minVersion} or later`;
    case "signedOut":
      return "Signed out";
    case "billingAmbiguous":
      return "Can't tell which account it would bill";
    default:
      return provider.error || "Unavailable";
  }
}
