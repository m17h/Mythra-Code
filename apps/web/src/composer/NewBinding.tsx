// What a new thread starts with: model, effort, access and account. The composer on New thread and a
// plan's send bar choose them with the same chips and start from the same defaults.
import type { EntityOf } from "@mythra/client";
import { type BindingInput, findModel, type ProjectId } from "@mythra/protocol";
import { useEffect, useState } from "react";
import { useProviders } from "../data/hooks.ts";
import {
  effortOn,
  type ProjectDefault,
  startingAccess,
  startingModel,
} from "../model-picker/defaults.ts";
import type { ModelRef } from "../model-picker/favorites.ts";
import { useAgentConfig } from "../project/data.ts";
import { useEngineSettings } from "../settings/data.ts";
import { AccountPicker } from "./AccountPicker.tsx";
import { accessChoices, agentName } from "./binding.ts";
import { keepStart, lastStart, startBasis } from "./lastShown.ts";
import { AccessPicker, ModelPicker } from "./pickers.tsx";
import { useModels } from "./useModels.ts";

export type NewBinding = ReturnType<typeof useNewBinding>;

const NO_FAVORITES: readonly ModelRef[] = [];

/**
 * What was chosen here, else the default for new threads (decisions/0017, model-picker/defaults.ts): the
 * project's own model, else the top favorite, else the first ready provider's; the project's effort,
 * else the user's default one, or the nearest the model has; the project's access, else "Ask first".
 */
export function useNewBinding(project: EntityOf<"project"> | null) {
  const { settings, phase } = useEngineSettings();
  const config = useAgentConfig(project ? (project.id as ProjectId) : null);
  const { status, providers } = useProviders();
  const list = [...providers.values()].filter((p) => p.id !== "unknown");
  const models = useModels(list.map((p) => String(p.id)));
  const [chosen, setChosen] = useState<Partial<BindingInput>>({});

  // Until both are read the defaults aren't known, and a message could go to the wrong model. What the
  // project's file said when this window last read it is shown meanwhile, never sent on.
  const noSettings = !settings && phase !== "live" && phase !== "error";
  const loading = noSettings || (project !== null && !config.data && !config.error);
  const unread = noSettings || (project !== null && !config.last && !config.error);
  const own: ProjectDefault | undefined = config.last
    ? config.last.resolved.effective.roles.main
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
  const providerId = (chosen.provider ?? (unread ? undefined : start.provider)) as
    | BindingInput["provider"]
    | undefined;
  const provider = providerId ? providers.get(providerId) : undefined;
  const options = models.get(String(providerId)) ?? [];
  const model = chosen.model ?? (unread ? undefined : start.model);
  const effort = effortOn(
    findModel(options, model),
    provider,
    chosen.effort ?? own?.effort,
    settings,
  );
  const permissionMode =
    chosen.permissionMode ??
    (unread ? undefined : startingAccess(config.last?.resolved, provider, settings));

  const binding: BindingInput | null =
    !loading && provider && model && permissionMode
      ? {
          provider: provider.id as BindingInput["provider"],
          model,
          effort,
          permissionMode,
          // Absent: the provider's default account (M3.38).
          ...(chosen.account ? { account: chosen.account } : {}),
        }
      : null;

  // The engine reports its providers and their models a moment after it starts.
  const waiting =
    unread || list.length === 0 || (providerId !== undefined && !models.has(providerId));
  const scope = project ? String(project.id) : "chat";
  const basis = startBasis(settings);
  const level = accessChoices(provider?.capabilities.permissionModes).find(
    (c) => c.mode.id === permissionMode,
  )?.level;
  const standard = !loading && !waiting && Object.keys(chosen).length === 0;
  useEffect(() => {
    if (standard && providerId && model && level && basis !== undefined)
      keepStart(scope, { provider: providerId, model, effort, level, basis });
  }, [standard, scope, providerId, model, effort, level, basis]);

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
    /** What the chips show while the engine hasn't said yet; null once it has. */
    waiting: waiting ? { last: lastStart(scope, basis) } : null,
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
  const last = c.waiting?.last;
  return (
    <>
      <ModelPicker
        providers={c.list}
        models={c.models}
        value={
          c.waiting
            ? (last ?? { provider: "", model: "", effort: null })
            : { provider: String(c.providerId ?? ""), model: c.model ?? "", effort: c.effort }
        }
        waiting={c.waiting !== null}
        onChange={c.choose}
        disabled={disabled}
      />
      <AccessPicker
        provider={c.provider}
        permissionMode={c.waiting ? "" : (c.permissionMode ?? "")}
        waiting={c.waiting !== null}
        lastLevel={last?.level}
        onChange={(permissionMode) => c.choose({ permissionMode })}
        disabled={disabled}
      />
      <AccountPicker
        // On the very first start it appears with the others, not before them.
        provider={c.waiting && !last ? undefined : c.provider}
        providerId={last?.provider}
        value={c.account}
        onPick={(account) => c.choose({ account })}
        disabled={disabled}
      />
    </>
  );
}
