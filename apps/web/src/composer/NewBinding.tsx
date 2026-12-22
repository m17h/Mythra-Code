// What a new thread starts with: model, effort, access and account. The composer on New thread and a
// plan's send bar choose them with the same chips and start from the same defaults.
import { type EntityOf, selectSettings } from "@mythra/client";
import type { BindingInput } from "@mythra/protocol";
import { useState } from "react";
import { useProviders, useSelector } from "../data/hooks.ts";
import { AccountPicker } from "./AccountPicker.tsx";
import { accessChoices, agentName } from "./binding.ts";
import { AccessPicker, ModelPicker } from "./pickers.tsx";
import { useModels } from "./useModels.ts";

export type NewBinding = ReturnType<typeof useNewBinding>;

/**
 * What was chosen here, else the project's default, else the user's settings, else the provider's
 * own default model and its "Ask first" mode.
 */
export function useNewBinding(project: EntityOf<"project"> | null) {
  const settings = useSelector(selectSettings);
  const { status, providers } = useProviders();
  const list = [...providers.values()].filter((p) => p.id !== "unknown");
  const models = useModels(list.map((p) => String(p.id)));
  const [chosen, setChosen] = useState<Partial<BindingInput>>({});

  const providerId =
    chosen.provider ??
    project?.defaultProvider ??
    list.find((p) => p.status === "ready")?.id ??
    list[0]?.id;
  const provider = providerId ? providers.get(providerId) : undefined;
  const defaults = providerId
    ? settings?.providers[providerId as BindingInput["provider"]]
    : undefined;
  const options = models.get(String(providerId)) ?? [];
  const model =
    chosen.model ??
    (project && project.defaultProvider === providerId ? project.defaultModel : undefined) ??
    defaults?.defaultModel ??
    options.find((m) => m.default)?.id ??
    options[0]?.id;
  const effort = chosen.effort !== undefined ? chosen.effort : (defaults?.defaultEffort ?? null);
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
    setChosen((now) =>
      // Another provider has its own access levels and sign-ins.
      next.provider && next.provider !== providerId
        ? { ...without(without(now, "permissionMode"), "account"), ...next }
        : { ...now, ...next },
    );

  return {
    /** The providers topic is live. */
    live: status?.phase === "live",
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

function without<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const { [key]: _gone, ...rest } = value;
  return rest;
}
