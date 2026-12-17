import { useMemo } from "react";
import type { Provider } from "../../types";
import type { HostContextResult, WireEffort, WireHostModel } from "../../lib/remote/wire";
import { favoriteModels, type ModelFavorites } from "../../lib/modelFavorites";
import { ModelSwitcher, type SwitcherEntry } from "../composer/ModelSwitcher";
import { ReasoningRail } from "../composer/ReasoningRail";
import { SWITCHER_PROVIDERS, switcherDefaultLabel } from "../composer/ComposerModelControls";
import { effortStops, type EffortStop, type ReasoningEffort, type SwitcherModel } from "../composer/models";

const NO_MODELS: WireHostModel[] = [];
const hostEffort = (effort: ReasoningEffort): WireEffort => effort === "ultra" ? "max" : effort;

/** The real model switcher and reasoning rail, filled with what the host
 * offers. The host checks every change, so nothing here decides what is allowed.
 *
 * Stars are this person's own picker preference, so they are the same ones the
 * local pickers use (per provider, by model id) and never change the host. */
export function RemoteModelControls({ context, chosen, name, provider, running, threadStarted, favorites, onToggleFavorite, onSettings, onDefaults, onNotice }: {
  context: HostContextResult | undefined;
  /** A new thread's choices, not yet saved in a thread. */
  chosen?: { model?: string; effort?: WireEffort };
  name: string;
  provider: Provider;
  running: boolean;
  threadStarted: boolean;
  favorites?: ModelFavorites;
  onToggleFavorite?: (provider: Provider, model: string) => void;
  onSettings: (change: { provider?: Provider; model?: string; effort?: WireEffort }) => void;
  onDefaults: () => void;
  onNotice: (message: string) => void;
}) {
  const model = chosen?.model ?? context?.selected.model ?? "";
  // Only Experiential Labs has "default" (send none), so it never carries over to or from another provider.
  const inherited = context?.selected.effort;
  const effort: ReasoningEffort = chosen?.effort
    ?? (provider === "openai_custom" ? context?.selected.provider === provider && inherited || "default" : inherited === "default" ? "medium" : inherited ?? "medium");
  const entries = useMemo<SwitcherEntry[]>(() => {
    const hosted = context?.providers ?? [];
    const ids = SWITCHER_PROVIDERS.filter((id) => id === provider || hosted.some((entry) => entry.id === id));
    return ids.map((id) => {
      const host = hosted.find((entry) => entry.id === id);
      const models: SwitcherModel[] = (host?.models ?? NO_MODELS).map((entry) => ({ id: entry.id, name: entry.name || entry.id, title: entry.id }));
      const own = id === provider ? model : "";
      return {
        id,
        issue: host && !host.ready ? `${host.name} isn't signed in on ${name}. Sign in on that device first.` : undefined,
        catalog: {
          source: `On ${name}`,
          models,
          selectedId: own,
          selectedName: models.find((entry) => entry.id === own)?.name ?? own,
          loading: !context,
          favorites: favorites ? favoriteModels(favorites, id) : undefined,
          onToggleFavorite: favorites && onToggleFavorite ? (value: string) => onToggleFavorite(id, value) : undefined,
          search: id === "openrouter" || id === "cursor" ? "always" : "auto",
        },
      };
    });
  }, [context, favorites, model, name, onToggleFavorite, provider]);
  const hostModel = context?.providers.find((entry) => entry.id === provider)?.models.find((entry) => entry.id === model);
  // LM Studio models list the efforts they accept; the rest use the provider's scale.
  const scale = effortStops(provider);
  const stops: EffortStop[] = provider === "lmstudio" && hostModel?.efforts.length
    ? scale.filter((stop) => hostModel.efforts.includes(stop.value as WireEffort))
    : scale;
  const defaultProvider = context?.selected.provider ?? provider;
  return <>
    <ModelSwitcher
      provider={provider}
      entries={entries}
      threadStarted={threadStarted}
      providerLock={running ? "Stop the running task before switching providers." : !context ? `Waiting for ${name}…` : undefined}
      defaultLabel={switcherDefaultLabel(entries, { provider: defaultProvider, model: context?.selected.provider === defaultProvider ? context?.selected.model ?? "" : "" })}
      onPick={(next, nextModel) => onSettings(next === provider
        ? { model: nextModel }
        : { provider: next, model: nextModel, ...(chosen?.effort === "default" ? { effort: undefined } : {}) })}
      onProvider={(next) => onSettings({ provider: next, ...(chosen?.effort === "default" ? { effort: undefined } : {}) })}
      onIssue={onNotice}
      onOpenDefaults={onDefaults}
    />
    <ReasoningRail
      stops={stops.length ? stops : scale}
      effort={effort}
      label={`Reasoning effort on ${name}`}
      onEffort={(next) => onSettings({ effort: hostEffort(next) })}
      fast={provider === "openai" ? { on: false, onToggle: () => onNotice(`Fast mode is set on ${name}.`) } : undefined}
    />
  </>;
}
