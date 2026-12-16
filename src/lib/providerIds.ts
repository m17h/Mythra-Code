import type { Provider } from "../types";

/** Only this explicit model variant is free independent of catalog changes. */
export function openRouterModelIsFree(model: string): boolean {
  return model.trim().toLowerCase().endsWith(":free");
}

/**
 * Codex reserves `lmstudio` as a built-in provider ID. Mythra Code registers its
 * configurable LM Studio destination under a private ID instead of shadowing
 * the built-in and invalidating the complete runtime configuration.
 */
export const LM_STUDIO_RUNTIME_PROVIDER_ID = "lmstudio_openkiwi";

/** IDs persisted by released Mythra Code builds before repository reunification. */
export const LM_STUDIO_PROVIDER_ALIASES = new Set([
  "lmstudio",
  "lmstudio_openkiwi",
  "openkiwi-lmstudio",
]);

export function isLmStudioProviderId(value: string | null | undefined): boolean {
  return Boolean(value && LM_STUDIO_PROVIDER_ALIASES.has(value.toLowerCase()));
}

/** The two providers Codex reaches with the user's own key through Mythra
 * Code's relay: same startup rules, always billed, never the ChatGPT account. */
export function isRelayProvider(provider: Provider): boolean {
  return provider === "openrouter" || provider === "openai_custom";
}

/** Every provider that runs through Codex without the OpenAI account. */
export function isRoutedProvider(provider: Provider): boolean {
  return isRelayProvider(provider) || provider === "lmstudio";
}

/** Provider ID sent to the Codex App Server for custom provider routes. */
export function runtimeModelProviderId(provider: Provider): string | undefined {
  if (provider === "openrouter") return "openrouter";
  // Experiential Labs. The ID dates from 1.36.0, and saved threads still carry it.
  if (provider === "openai_custom") return "openai_custom";
  if (provider === "lmstudio") return LM_STUDIO_RUNTIME_PROVIDER_ID;
  return undefined;
}
