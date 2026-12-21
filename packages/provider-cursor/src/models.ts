// Cursor's model catalog and per-session model settings. Models come from the
// `cursor/list_available_models` extension; a session's model and its reasoning level are set
// through the `configOptions` the agent advertises (the "parameterized" picker, which the client
// opts into at `initialize`).
// quirk: CURSOR-002
import type { ProviderModel } from "@mythra/provider-kit";
import { arr, isObject, type JsonObject, str } from "./wire.ts";

export interface ConfigOption {
  id: string;
  category: string;
  values: string[];
  current: string | undefined;
}

/** The `configOptions` entries of a catalog model or a session (`select` options only). */
export function configOptions(list: unknown): ConfigOption[] {
  return arr(list).flatMap((o) => {
    if (!isObject(o) || typeof o.id !== "string") return [];
    const values = arr(o.options).flatMap((v) => {
      if (isObject(v) && typeof v.value === "string") return [v.value];
      // Grouped options: `{ group, name, options: [...] }`.
      return isObject(v)
        ? arr(v.options).flatMap((g) =>
            isObject(g) && typeof g.value === "string" ? [g.value] : [],
          )
        : [];
    });
    return [{ id: o.id, category: str(o.category) ?? "", values, current: str(o.currentValue) }];
  });
}

/** The reasoning-level option (`thought_level`): what Mythra calls effort. */
export function effortOption(options: readonly ConfigOption[]): ConfigOption | undefined {
  return options.find((o) => o.category === "thought_level" && o.values.length > 0);
}

/** The model the user's own Cursor uses, from the settings copy, to mark as the default. */
export function userModel(config: JsonObject | null): string | undefined {
  if (!config) return undefined;
  const selected = config.selectedModel;
  if (typeof selected === "string") return selected;
  if (isObject(selected) && typeof selected.modelId === "string") return selected.modelId;
  return isObject(config.model) ? str(config.model.modelId) : undefined;
}

/** The catalog as Mythra lists it. Efforts are the model's `thought_level` values, if any. */
export function catalogModels(result: unknown, config: JsonObject | null): ProviderModel[] {
  const models = isObject(result) ? arr(result.models) : [];
  const preferred = userModel(config);
  const out: ProviderModel[] = [];
  for (const m of models) {
    if (!isObject(m) || typeof m.value !== "string" || m.value === "") continue;
    const effort = effortOption(configOptions(m.configOptions));
    out.push({
      id: m.value,
      label: str(m.name) ?? m.value,
      ...(effort ? { efforts: effort.values } : {}),
      ...(m.value === preferred ? { default: true } : {}),
    });
  }
  return out;
}
