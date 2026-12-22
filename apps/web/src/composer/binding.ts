// What the composer's pickers offer, derived only from what the engine reports: a provider's
// capabilities (permission modes, efforts), its models, and the thread's binding. Never from a
// provider's name (AGENTS.md, "The UI reads provider capabilities").
import type { EntityOf } from "@mythra/client";
import type { AccessLevel, ModelInfo, PermissionMode } from "@mythra/protocol";
import { listText } from "../locale.ts";

export type Provider = EntityOf<"provider">;
export type Model = ModelInfo;
type ProviderMode = Provider["capabilities"]["permissionModes"][number];

const LEVELS: readonly AccessLevel[] = ["readOnly", "ask", "autoEdit", "full"];

export const ACCESS: Record<AccessLevel, { label: string }> = {
  readOnly: { label: "Read only" },
  ask: { label: "Ask first" },
  autoEdit: { label: "Edit files" },
  full: { label: "Full access" },
};

export function isLevel(value: unknown): value is AccessLevel {
  return LEVELS.includes(value as AccessLevel);
}

/** One choice per access level the provider offers, narrowest first. Unknown levels fail closed. */
export function accessChoices(
  modes: readonly ProviderMode[] | undefined,
): { level: AccessLevel; mode: PermissionMode }[] {
  const out: { level: AccessLevel; mode: PermissionMode }[] = [];
  for (const level of LEVELS) {
    const mode = modes?.find((m) => m.level === level);
    if (!mode) continue;
    // A value this client doesn't know claims nothing, like an absent one.
    const { id, label, enforcement: e } = mode;
    out.push({
      level,
      mode: { id, label, level, ...(e && e !== "unknown" ? { enforcement: e } : {}) },
    });
  }
  return out;
}

/**
 * The note beside a level, from what the provider says holds the mode to it. A mode that doesn't
 * say gets no note: the picker never claims a limit the engine didn't report.
 */
export function accessSub(mode: {
  level: AccessLevel;
  enforcement?: ProviderMode["enforcement"];
}): string | undefined {
  const { level, enforcement } = mode;
  if (level === "full") return enforcement === "none" ? "never asks" : undefined;
  if (level !== "autoEdit") return undefined;
  if (enforcement === "osSandbox") return "commands sandboxed";
  return enforcement === "approvalOnly" ? "asks before commands" : undefined;
}

const SANDBOX_LIMITS =
  "they can read most of your disk but write only in this checkout, its Git data and your temp folder";

/** "Read only", "Read only and Edit files", "Read only, Ask first and Edit files". */
function levelNames(levels: readonly AccessLevel[]): string {
  const names = levels.map((l) => ACCESS[l].label);
  return names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * What the provider's limits are, for the Access picker's foot: a sandbox that holds every level
 * below Full access, a permission check alone, or which levels have which when they differ (a
 * sandboxed Read only and Edit files beside an Ask first with none). Undefined when a level below
 * Full access reports nothing or reports no limit, so nothing is claimed that a mode doesn't do.
 */
export function enforcementNote(modes: readonly ProviderMode[] | undefined): string | undefined {
  const choices = accessChoices(modes);
  const below = choices.filter((c) => c.level !== "full");
  const full = choices.find((c) => c.level === "full")?.mode.enforcement;
  const by = (e: PermissionMode["enforcement"]) =>
    below.filter((c) => c.mode.enforcement === e).map((c) => c.level);
  const sandboxed = by("osSandbox");
  const checked = by("approvalOnly");
  if (!below.length || sandboxed.length + checked.length < below.length) return undefined;
  const rest = full === "none" ? " Full access has no sandbox." : "";
  if (!checked.length) return `Commands run in a sandbox: ${SANDBOX_LIMITS}.${rest}`;
  if (!sandboxed.length) {
    return "There's no sandbox: a command you allow runs with your account's full access.";
  }
  const has = checked.length === 1 ? "has" : "have";
  const run = sandboxed.length === 1 ? "runs" : "run";
  return (
    `${levelNames(checked)} ${has} no sandbox: what you allow can act anywhere your account can. ` +
    `${levelNames(sandboxed)} ${run} commands in a sandbox: ${SANDBOX_LIMITS}.${rest}`
  );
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

/** Why models its provider has released aren't listed: the installed program is too old for them. */
export function newerModelsNote(provider: Provider): string | undefined {
  const newer = provider.newerModels;
  if (!newer) return undefined;
  const names = listText(newer.models);
  const need = newer.models.length > 1 ? "need" : "needs";
  const have = provider.version ? ` You have ${provider.version}.` : "";
  const how = newer.update ? ` To update, run “${newer.update}” in a terminal.` : "";
  return `${names} ${need} ${provider.displayName ?? "version"} ${newer.version} or later.${have}${how}`;
}

/** Group label for a provider's models: the account it bills ("Claude Max", "API key"). */
export function accountLabel(provider: Provider): string {
  return provider.auth.label || "Unknown account";
}

/** Why a provider's models can't be chosen right now, in words, or undefined when they can. */
export function unavailable(provider: Provider | undefined): string | undefined {
  if (!provider) return "This provider isn't available";
  if (provider.status !== "ready" && provider.apiKey?.rejected) {
    return `Your ${provider.apiKey.label} was rejected. Replace it in Settings › Providers`;
  }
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
    case "needsSetup":
      return provider.apiKey
        ? `Add your ${provider.apiKey.label} in Settings › Providers`
        : "Needs setting up in Settings › Providers";
    default:
      return provider.error || "Unavailable";
  }
}
