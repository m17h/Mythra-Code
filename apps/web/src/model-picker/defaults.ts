// What a new thread starts with (decisions/0017, F13 and F14), and what the model picker marks
// "Default": one rule for both, from what the engine reports.
import {
  DEFAULT_EFFORT,
  findModel,
  type ResolvedAgentConfig,
  startingEffort,
} from "@mythra/protocol";
import {
  accessChoices,
  effortsFor,
  type Model,
  modeAtMost,
  type Provider,
  unavailable,
} from "../composer/binding.ts";
import { useModels } from "../composer/useModels.ts";
import { useProviders } from "../data/hooks.ts";
import { type Settings, useEngineSettings } from "../settings/data.ts";
import { useQueuedSetting } from "../settings/useQueuedSetting.ts";
import type { ModelRef } from "./favorites.ts";

type Models = ReadonlyMap<string, readonly Model[]>;

/**
 * The first favorite that can run now: its provider is set up and still lists the model. While a
 * provider's list loads, its favorite counts.
 */
export function topFavorite(
  favorites: readonly ModelRef[],
  providers: readonly Provider[],
  models: Models,
): ModelRef | undefined {
  return favorites.find((f) => {
    if (unavailable(providers.find((p) => p.id === f.provider))) return false;
    const list = models.get(f.provider);
    return !list || !!findModel(list, f.model);
  });
}

/** A project's own choice for its threads (its Threads role), any part of it unset. */
export interface ProjectDefault {
  provider?: string | undefined;
  model?: string | undefined;
  effort?: string | null | undefined;
}

/**
 * The model a new thread starts with: the project's own default, else the top favorite, else the first
 * ready provider's default model (Claude Code's is its newest Opus).
 */
export function startingModel(o: {
  project: ProjectDefault | undefined;
  favorites: readonly ModelRef[];
  providers: readonly Provider[];
  models: Models;
  settings: Settings | null;
}): { provider: string | undefined; model: string | undefined } {
  const own = (id: string) => {
    const set = o.settings?.providers[id as keyof Settings["providers"]]?.defaultModel;
    const list = o.models.get(id) ?? [];
    return set ?? list.find((m) => m.default)?.id ?? list[0]?.id;
  };
  const { provider, model } = o.project ?? {};
  if (provider) return { provider, model: model ?? own(provider) };
  const top = topFavorite(o.favorites, o.providers, o.models);
  if (top) return top;
  const first = (o.providers.find((p) => !unavailable(p)) ?? o.providers[0])?.id;
  return { provider: first, model: first && own(first) };
}

/** The effort that goes with it: what's wanted, else the user's default, or the nearest the model has. */
export function effortOn(
  model: Model | undefined,
  provider: Provider | undefined,
  wanted: string | null | undefined,
  settings: Settings | null,
): string | null {
  return startingEffort(
    wanted ?? settings?.defaultEffort ?? DEFAULT_EFFORT,
    effortsFor(model, provider),
  );
}

/**
 * The access level it starts on, as the provider's mode: the project's own, else the user's default for
 * the provider, else "Ask first". The engine has already refused what only the repository's file asks
 * for (decisions/0018). A provider without the level gets the widest one below it.
 */
export function startingAccess(
  config: Pick<ResolvedAgentConfig, "effective" | "origins"> | undefined,
  provider: Provider | undefined,
  settings: Settings | null,
): string | undefined {
  const modes = provider?.capabilities.permissionModes;
  const origin = config?.origins.access;
  const own = origin && origin.source !== "builtin" ? config?.effective.access : undefined;
  const set = settings?.providers[provider?.id as keyof Settings["providers"]];
  if (!own && set?.defaultPermissionMode) return set.defaultPermissionMode;
  return (modeAtMost(modes, own ?? "ask") ?? accessChoices(modes)[0]?.mode)?.id;
}

/** The model new threads start with given some favorites, whatever this picker offers. */
export function useStandardModel(): (favorites: readonly ModelRef[]) => ModelRef | undefined {
  const { settings } = useEngineSettings();
  const { providers } = useProviders();
  const list = [...providers.values()].filter((p) => p.id !== "unknown");
  const models = useModels(list.map((p) => String(p.id)));
  return (favorites) => {
    const project = undefined;
    const at = startingModel({ project, favorites, providers: list, models, settings });
    return at.provider && at.model ? { provider: at.provider, model: at.model } : undefined;
  };
}

const readEffort = (s: Settings | null) => s?.defaultEffort ?? DEFAULT_EFFORT;

/** The user's default effort for new threads, kept by the engine. */
export function useDefaultEffort() {
  return useQueuedSetting<string>(readEffort, (defaultEffort) => ({ defaultEffort }));
}
