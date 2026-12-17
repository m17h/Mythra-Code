import { CLAUDE_FALLBACK_MODELS } from "../ClaudeModelControl";
import { openAiModelOptions, type RuntimeModel } from "../ModelPowerControl";
import { ProviderLogo } from "../BrandLogos";
import type { AppSelectOption } from "../AppSelectMenu";
import type { OpenRouterModel } from "../OpenRouterModelControl";
import { DEFAULT_CURSOR_MODEL, THEMES, customThemeIdOf } from "../../lib/appConfig";
import { isClaudeDefaultModel, isClaudeModelSuperseded, visibleClaudeModels, type ClaudeModel } from "../../lib/claude";
import type { CursorModel } from "../../lib/cursor";
import type { LMStudioModel } from "../../lib/lmStudio";
import { OPENAI_CUSTOM_NAME, openAiCustomModelDetail, type OpenAiCustomModel } from "../../lib/openaiCustom";
import type { ChildAgentReadiness } from "../../lib/childAgents";
import { headSpec, type CustomThemeLibrary } from "../../lib/customThemes/store";
import type { Provider, ThemeId } from "../../types";

/** Model catalogs as Settings reads them: one place for every picker. */
export type ModelCatalogs = {
  runtimeModels: RuntimeModel[];
  claudeModels: ClaudeModel[];
  cursorModels: CursorModel[];
  openRouterModels: OpenRouterModel[];
  lmStudioModels: LMStudioModel[];
  openAiCustomModels: OpenAiCustomModel[];
};

export const PROVIDER_LABELS: Record<Provider, string> = {
  openai: "OpenAI",
  claude: "Claude",
  cursor: "Cursor",
  openrouter: "OpenRouter",
  lmstudio: "LM Studio",
  openai_custom: OPENAI_CUSTOM_NAME,
};

export const PROVIDER_OPTIONS: AppSelectOption[] = [
  { value: "openai", label: "OpenAI", detail: "ChatGPT plan or API key", icon: <ProviderLogo provider="openai" size={15} /> },
  { value: "claude", label: "Claude", detail: "Claude Code · subscription or API key", icon: <ProviderLogo provider="claude" size={15} /> },
  { value: "cursor", label: "Cursor", detail: "Cursor subscription", icon: <ProviderLogo provider="cursor" size={15} /> },
  { value: "openrouter", label: "OpenRouter", detail: "API model routing", icon: <ProviderLogo provider="openrouter" size={15} /> },
  { value: "lmstudio", label: "LM Studio", detail: "Local models", icon: <ProviderLogo provider="lmstudio" size={15} /> },
  { value: "openai_custom", label: OPENAI_CUSTOM_NAME, detail: "Model gateway · API key", keywords: "custom endpoint", icon: <ProviderLogo provider="openai_custom" size={15} /> },
];

export function savedClaudeModelDisplay(provider: Provider, selectedModel: string, catalogs: ModelCatalogs): Omit<AppSelectOption, "value"> | undefined {
  if (provider === "claude" && isClaudeDefaultModel(selectedModel, catalogs.claudeModels.find((entry) => entry.id === selectedModel)?.displayName)) {
    return { label: "Provider default (saved)", detail: "Choose a named Claude model", icon: <ProviderLogo provider="claude" size={15} /> };
  }
  if (provider !== "claude" || !isClaudeModelSuperseded(catalogs.claudeModels, selectedModel)) return undefined;
  return { label: "Superseded Claude model", detail: "Choose a current model", icon: <ProviderLogo provider="claude" size={15} /> };
}

export function modelOptionsForProvider(provider: Provider, selectedModel: string, catalogs: ModelCatalogs): AppSelectOption[] {
  let options: AppSelectOption[];
  if (provider === "openai") {
    options = openAiModelOptions(catalogs.runtimeModels).map((entry) => ({ value: entry.id, label: entry.name, detail: entry.tagline }));
  } else if (provider === "claude") {
    const source = catalogs.claudeModels.length ? catalogs.claudeModels : CLAUDE_FALLBACK_MODELS;
    options = visibleClaudeModels(source).map((entry) => ({
      value: entry.id,
      label: entry.displayName,
      detail: entry.description || entry.resolvedModel,
      keywords: entry.resolvedModel,
      disabled: entry.disabled,
    }));
  } else if (provider === "cursor") {
    options = (catalogs.cursorModels.length ? catalogs.cursorModels : [{ id: DEFAULT_CURSOR_MODEL, name: "Auto", configOptions: [] }])
      .map((entry) => ({ value: entry.id, label: entry.name || entry.id, detail: entry.id }));
  } else if (provider === "lmstudio") {
    options = catalogs.lmStudioModels.map((entry) => ({
      value: entry.id,
      label: entry.displayName || entry.id,
      detail: `${entry.publisher}${entry.trainedForToolUse ? " · tool use" : ""}`,
    }));
  } else if (provider === "openai_custom") {
    options = catalogs.openAiCustomModels.map((entry) => ({ value: entry.id, label: entry.id, detail: openAiCustomModelDetail(entry) }));
  } else {
    options = catalogs.openRouterModels.map((entry) => ({ value: entry.id, label: entry.name || entry.id, detail: entry.id, keywords: entry.description }));
  }
  const selectedClaudeModelIsHidden = provider === "claude"
    && (isClaudeDefaultModel(selectedModel, catalogs.claudeModels.find((entry) => entry.id === selectedModel)?.displayName)
      || isClaudeModelSuperseded(catalogs.claudeModels, selectedModel));
  if (selectedModel && !selectedClaudeModelIsHidden && !options.some((entry) => entry.value === selectedModel)) {
    const savedClaudeModel = provider === "claude" ? catalogs.claudeModels.find((entry) => entry.id === selectedModel) : undefined;
    options = [{
      value: selectedModel,
      label: savedClaudeModel?.displayName ?? selectedModel,
      detail: savedClaudeModel
        ? `${savedClaudeModel.description || savedClaudeModel.resolvedModel} · Current saved model`
        : "Current saved model",
    }, ...options];
  }
  return options.map((option) => ({ ...option, icon: <ProviderLogo provider={provider} size={15} /> }));
}

/** Whether the *chosen* provider is connected. Picking Claude for titles must
 * never turn into a demand to sign into OpenAI. */
export function providerReady(provider: Provider, readiness: ChildAgentReadiness): boolean {
  if (provider === "openai") return readiness.openAiSignedIn;
  if (provider === "claude") return readiness.claudeReady;
  if (provider === "cursor") return readiness.cursorReady;
  if (provider === "openrouter") return readiness.openRouterReady;
  if (provider === "openai_custom") return readiness.openAiCustomReady === true;
  // LM Studio does not always report readiness; an unreported answer is no
  // reason to say a local server is missing.
  return readiness.lmStudioReady !== false;
}

/** A theme setting's display name: a built-in's name, or a custom theme's current name. */
export function themeSettingName(theme: ThemeId, library: CustomThemeLibrary): string {
  const custom = customThemeIdOf(theme);
  if (!custom) return THEMES.find((entry) => entry.id === theme)?.name ?? theme;
  const record = library.themes.find((entry) => entry.id === custom);
  return record ? headSpec(record).name : "A deleted custom theme";
}

/** "max" → "Max": plan names arrive as lowercase ids. */
export function sentenceCase(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}
