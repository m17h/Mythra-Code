// Who a hand-off continues on. By default the other provider (the point of a hand-off), on its
// default model, at the same access level the source had or the widest one below it. Chosen from
// what the engine reports (providers' status, models and permission modes), never from a name.
import type { EntityOf } from "@mythra/client";
import { type AccessLevel, type BindingInput, findModel, type ModelInfo } from "@mythra/protocol";
import { effortsFor, modeAtMost, unavailable } from "../composer/binding.ts";

type Provider = EntityOf<"provider">;

export interface Target {
  provider: string;
  model: string;
  effort: string | null;
  permissionMode: string;
  /** Absent: the provider's default account. */
  account?: BindingInput["account"];
}

/** The provider to suggest: another ready one first, else the source's own. */
export function suggestProvider(
  providers: readonly Provider[],
  sourceProvider: string,
): Provider | undefined {
  const ready = providers.filter((p) => !unavailable(p));
  return ready.find((p) => p.id !== sourceProvider) ?? ready.find((p) => p.id === sourceProvider);
}

/** A full target on `provider`: its default model (or first), keeping the effort when it fits. */
export function targetOn(
  provider: Provider,
  models: readonly ModelInfo[],
  access: AccessLevel,
  prefer?: { model?: string | undefined; effort?: string | null | undefined },
): Target | undefined {
  const model = findModel(models, prefer?.model) ?? models.find((m) => m.default) ?? models[0];
  const mode = modeAtMost(provider.capabilities.permissionModes, access);
  if (!model || !mode) return undefined;
  const efforts = effortsFor(model, provider);
  const effort = prefer?.effort && efforts.includes(prefer.effort) ? prefer.effort : null;
  return { provider: provider.id, model: model.id, effort, permissionMode: mode.id };
}

/** The binding `handoff.preview` and `handoff.start` take. */
export function bindingOf(t: Target): BindingInput {
  return {
    provider: t.provider as BindingInput["provider"],
    model: t.model,
    effort: t.effort,
    permissionMode: t.permissionMode,
    ...(t.account ? { account: t.account } : {}),
  };
}
