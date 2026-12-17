import { useMemo } from "react";
import type { Provider } from "../../types";
import type { ClaudeModel } from "../../lib/claude";
import type { CursorModel } from "../../lib/cursor";
import type { LMStudioModel } from "../../lib/lmStudio";
import type { OpenAiCustomModel } from "../../lib/openaiCustom";
import type { OpenRouterModel } from "../../lib/openRouterCatalog";
import { ModelSwitcher, type SwitcherEntry } from "./ModelSwitcher";
import { providerName } from "../ui";
import { ReasoningRail } from "./ReasoningRail";
import {
  claudeCatalog, cursorCatalog, effortStops, lmStudioCatalog, openAiCatalog, openAiCustomCatalog, openRouterCatalog,
  type ReasoningEffort, type RuntimeModel,
} from "./models";

/** "OpenAI · GPT-5.6 Sol" for the switcher's footer, named from the provider's own catalog. */
export function switcherDefaultLabel(entries: SwitcherEntry[], defaults: { provider: Provider; model: string }): string {
  const catalog = entries.find((entry) => entry.id === defaults.provider)?.catalog;
  const name = catalog?.models.find((entry) => entry.id === defaults.model)?.name ?? defaults.model;
  return name ? `${providerName(defaults.provider)} · ${name}` : providerName(defaults.provider);
}

/** The order of the switcher's provider pane. */
export const SWITCHER_PROVIDERS: Provider[] = ["openai", "claude", "cursor", "openai_custom", "openrouter", "lmstudio"];

interface Catalog<T> { models: T; loading?: boolean; error?: string; onRefresh?: () => void }

/**
 * The start of this computer's composer bar after Attach: the model switcher
 * and the reasoning rail, built from every provider's catalog so the switcher
 * can show any provider's models without switching first.
 */
export function ComposerModelControls({
  provider, model, effort, fast, threadStarted, providerLock, disabled, issues, defaults,
  openai, claude, cursor, openrouter, openaiCustom, lmstudio,
  favorites, onToggleFavorite, onPick, onProvider, onEffort, onFast, onIssue, onOpenDefaults,
}: {
  provider: Provider;
  /** The thread's model, with the provider default already applied. */
  model: string;
  effort: ReasoningEffort;
  fast: boolean;
  threadStarted: boolean;
  providerLock?: string;
  disabled?: boolean;
  /** Sign-in or setup problems by provider. */
  issues: Partial<Record<Provider, string>>;
  /** What new threads start with. */
  defaults: { provider: Provider; model: string };
  openai: Catalog<RuntimeModel[]>;
  claude: Catalog<ClaudeModel[]> & { signedIn?: boolean; onUnavailableModel?: (model: ClaudeModel) => void };
  cursor: Catalog<CursorModel[]>;
  openrouter: Catalog<OpenRouterModel[]> & { searching?: boolean; onDiscover?: (query: string) => void };
  openaiCustom: Catalog<OpenAiCustomModel[]> & { ready?: boolean };
  lmstudio: Catalog<LMStudioModel[]>;
  favorites: (provider: Provider) => string[];
  onToggleFavorite: (provider: Provider, model: string) => void;
  onPick: (provider: Provider, model: string) => void;
  onProvider: (provider: Provider) => void;
  onEffort: (effort: ReasoningEffort) => void;
  onFast: (on: boolean) => void;
  onIssue: (message: string) => void;
  onOpenDefaults: () => void;
}) {
  const entries = useMemo<SwitcherEntry[]>(() => {
    const own = (id: Provider) => id === provider ? model : "";
    const common = (id: Provider, catalog: Catalog<unknown>) => ({
      loading: catalog.loading,
      // Keep the provider's own reason (a rejected key, an unreachable server).
      warning: catalog.error
        ? `${catalog.error.replace(/[.\s]+$/, "")} · ${Array.isArray(catalog.models) && catalog.models.length ? "showing the last list" : "no models loaded"}`
        : undefined,
      onRefresh: catalog.onRefresh,
      favorites: favorites(id),
      onToggleFavorite: (value: string) => onToggleFavorite(id, value),
    });
    const build: Record<Provider, () => SwitcherEntry["catalog"]> = {
      openai: () => openAiCatalog(openai.models, own("openai"), common("openai", openai)),
      claude: () => claudeCatalog(claude.models, own("claude"), {
        signedIn: claude.signedIn,
        onUnavailableModel: claude.onUnavailableModel,
        ...common("claude", claude),
        warning: claude.error || undefined,
      }),
      cursor: () => cursorCatalog(cursor.models, own("cursor"), common("cursor", cursor)),
      openrouter: () => openRouterCatalog(openrouter.models, own("openrouter"), {
        ...common("openrouter", openrouter),
        searching: openrouter.searching,
        onQuery: openrouter.onDiscover,
      }),
      openai_custom: () => openAiCustomCatalog(openaiCustom.models, own("openai_custom"), { ...common("openai_custom", openaiCustom), ready: openaiCustom.ready }),
      lmstudio: () => lmStudioCatalog(lmstudio.models, own("lmstudio"), {
        ...common("lmstudio", lmstudio),
        ...(provider === "lmstudio" ? { effort, onEffort } : {}),
      }),
    };
    return SWITCHER_PROVIDERS.map((id) => ({ id, catalog: build[id](), issue: issues[id] }));
  }, [claude, cursor, effort, favorites, issues, lmstudio, model, onEffort, onToggleFavorite, openai, openaiCustom, openrouter, provider]);

  const defaultLabel = switcherDefaultLabel(entries, defaults);
  const lmStudioModel = provider === "lmstudio" ? lmstudio.models.find((entry) => entry.id === model) : undefined;
  const stops = effortStops(provider, lmStudioModel);
  return <>
    <ModelSwitcher
      provider={provider}
      entries={entries}
      threadStarted={threadStarted}
      providerLock={providerLock}
      disabled={disabled}
      defaultLabel={defaultLabel}
      onPick={onPick}
      onProvider={onProvider}
      onIssue={onIssue}
      onOpenDefaults={onOpenDefaults}
    />
    <ReasoningRail
      stops={stops}
      effort={effort}
      onEffort={onEffort}
      label="Reasoning effort"
      fast={provider === "openai" ? { on: fast, onToggle: onFast } : undefined}
    />
  </>;
}
