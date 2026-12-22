// Who a new attempt runs on, for Hand off and Try another approach: the suggested provider
// (target.ts), or the model the user picked on the way here, until they pick another model, effort
// or access level.
import type { EntityOf } from "@mythra/client";
import type { AccessLevel, BindingInput, ModelInfo } from "@mythra/protocol";
import { useState } from "react";
import { useModels } from "../composer/useModels.ts";
import { useProviders } from "../data/hooks.ts";
import { suggestProvider, type Target, targetOn } from "./target.ts";

type Thread = EntityOf<"thread">;
type Provider = EntityOf<"provider">;

export function useTarget(thread: Thread, first?: Partial<BindingInput>) {
  const { providers: table } = useProviders();
  const providers = [...table.values()];
  const models = useModels(providers.map((p) => p.id));
  const [chosen, setChosen] = useState<Target | null>(null);
  const target = chosen ?? opening(providers, models, thread, first);
  const provider = providers.find((p) => p.id === target?.provider);

  const change = (next: Partial<BindingInput>) => {
    if (!target) return;
    const prov = providers.find((x) => x.id === (next.provider ?? target.provider));
    if (!prov) return;
    const access = thread.binding.accessLevel as AccessLevel;
    const t = targetOn(prov, models.get(prov.id) ?? [], access, {
      model: next.model ?? (next.provider ? undefined : target.model),
      effort: next.effort === undefined ? target.effort : next.effort,
    });
    if (!t) return;
    // An access level picked here outlives a change of model or effort: it never widens by itself.
    const kept = prov.id === target.provider ? target.permissionMode : t.permissionMode;
    setChosen({ ...t, permissionMode: next.permissionMode ?? kept });
  };

  return { providers, models, provider, target, change };
}

/** Null until that provider's models are here: never another one in its place meanwhile. */
function opening(
  providers: readonly Provider[],
  models: ReadonlyMap<string, readonly ModelInfo[]>,
  thread: Thread,
  first: Partial<BindingInput> | undefined,
): Target | null {
  const p = first?.provider
    ? providers.find((x) => x.id === first.provider)
    : suggestProvider(providers, thread.binding.provider);
  const list = p ? models.get(p.id) : undefined;
  if (!p || !list?.length) return null;
  return (
    targetOn(p, list, thread.binding.accessLevel as AccessLevel, {
      model: first?.model,
      effort: first?.effort === undefined ? thread.binding.effort : first.effort,
    }) ?? null
  );
}
