// What a new thread starts with: model, effort, access and account. The composer on New thread and a
// plan's send bar choose them with the same chips and start from the same defaults.
import type { EntityOf } from "@mythra/client";
import type { BindingInput, ProjectId } from "@mythra/protocol";
import { useState } from "react";
import { useProviders } from "../data/hooks.ts";
import { effortOn, type ProjectDefault, startingModel } from "../model-picker/defaults.ts";
import type { ModelRef } from "../model-picker/favorites.ts";
import { useAgentConfig } from "../project/data.ts";
import { useEngineSettings } from "../settings/data.ts";
import { AccountPicker } from "./AccountPicker.tsx";
import { accessChoices, agentName } from "./binding.ts";
import { AccessPicker, ModelPicker } from "./pickers.tsx";
import { useModels } from "./useModels.ts";

export type NewBinding = ReturnType<typeof useNewBinding>;

const NO_FAVORITES: readonly ModelRef[] = [];

/**
 * What was chosen here, else the default for new threads (decisions/0017, model-picker/defaults.ts): the
 * project's own model, else the top favorite, else the first ready provider's; the project's effort,
 * else the user's default one, or the nearest the model has. Access is the provider's "Ask first" mode.
 */
export function useNewBinding(project: EntityOf<"project"> | null) {
  const { settings, phase } = useEngineSettings();
  const config = useAgentConfig(project ? (project.id as ProjectId) : null);
  const { status, providers } = useProviders();
  const list = [...providers.values()].filter((p) => p.id !== "unknown");
  const models = useModels(list.map((p) => String(p.id)));
  const [chosen, setChosen] = useState<Partial<BindingInput>>({});

  // Until both are read the defaults aren't known, and a message could go to the wrong model.
  const loading =
    (!settings && phase !== "live" && phase !== "error") ||
    (project !== null && !config.data && !config.error);
  const own: ProjectDefault | undefined = config.data
    ? config.data.resolved.effective.roles.main
    : project
      ? { provider: project.defaultProvider, model: project.defaultModel }
      : undefined;
  const start = startingModel({
    project: own,
    favorites: settings?.favoriteModels ?? NO_FAVORITES,
    providers: list,
    models,
    settings,
  });
  const providerId = (chosen.provider ?? (loading ? undefined : start.provider)) as
    | BindingInput["provider"]
    | undefined;
  const provider = providerId ? providers.get(providerId) : undefined;
  const defaults = providerId ? settings?.providers[providerId] : undefined;
  const options = models.get(String(providerId)) ?? [];
  const model = chosen.model ?? (loading ? undefined : start.model);
  const effort = effortOn(
    options.find((m) => m.id === model),
    provider,
    chosen.effort ?? own?.effort,
    settings,
  );
  const modes = accessChoices(provider?.capabilities.permissionModes);
  const permissionMode =
    chosen.permissionMode ??
    defaults?.defaultPermissionMode ??
    modes.find((c) => c.level === "ask")?.mode.id ??
    modes[0]?.mode.id;

  const binding: BindingInput | null =
    provider && model && permissionMode
      ? {
          provider: provider.id as BindingInput["provider"],
          model,
          effort,
          permissionMode,
          // Absent: the provider's default account (M3.38).
          ...(chosen.account ? { account: chosen.account } : {}),
        }
      : null;

  const choose = (next: Partial<BindingInput>) =>
    setChosen((now) => {
      // Any choice keeps the model it was made on, whatever becomes the default meanwhile.
      const all = { ...now };
      if (providerId && model) Object.assign(all, { provider: providerId, model });
      // Another provider has its own access levels and sign-ins.
      if (next.provider && next.provider !== providerId) {
        delete all.permissionMode;
        delete all.account;
      }
      Object.assign(all, next);
      // The new model doesn't take the effort chosen for the last one: back to the default.
      if (all.effort === null) delete all.effort;
      return all;
    });

  return {
    /** The providers topic is live. */
    live: status?.phase === "live",
    /** The defaults for new threads aren't read yet. */
    loading,
    list,
    models,
    provider,
    providerId,
    model,
    effort,
    permissionMode,
    account: chosen.account,
    /** The agent's name in a sentence ("Opus 5.5"). */
    name: agentName(options, model),
    /** Null until there's a model and an access level to start with. */
    binding,
    choose,
  };
}

/** The model, access and account chips. */
export function BindingChips({
  choice: c,
  disabled,
}: {
  choice: NewBinding;
  /** Why nothing can be chosen now. */
  disabled: string | undefined;
}) {
  return (
    <>
      <ModelPicker
        providers={c.list}
        models={c.models}
        value={{ provider: String(c.providerId ?? ""), model: c.model ?? "", effort: c.effort }}
        onChange={c.choose}
        disabled={disabled}
      />
      <AccessPicker
        provider={c.provider}
        permissionMode={c.permissionMode ?? ""}
        onChange={(permissionMode) => c.choose({ permissionMode })}
        disabled={disabled}
      />
      <AccountPicker
        provider={c.provider}
        value={c.account}
        onPick={(account) => c.choose({ account })}
        disabled={disabled}
      />
    </>
  );
}
