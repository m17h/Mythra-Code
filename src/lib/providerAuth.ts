import { safeErrorText } from "./errors";
import { invoke } from "@tauri-apps/api/core";
import type { Account, Provider } from "../types";
import type { ClaudeRuntimeStatus } from "./claude";

/**
 * Direct API-key billing for the OpenAI (Codex) and Anthropic (Claude Code)
 * providers. Keys are saved or removed immediately in the OS credential
 * store, separately from voice-input keys and from each CLI's own sign-in;
 * no command ever returns a saved key. Choosing how a provider bills also
 * applies immediately and is refused while that provider has active work.
 */

export type ApiKeyProvider = "openai" | "anthropic";
export type ProviderKeyState = "saved" | "missing" | "unavailable";
export type ClaudeBilling = "subscription" | "apiKey";

// Native admission protects dispatched work. These leases cover the earlier
// renderer awaits, including drafts that do not have a thread id yet.
type AuthPreparationProvider = ApiKeyProvider | "cursor" | "openrouter" | "lmstudio";
const preparations: Record<AuthPreparationProvider, Set<symbol>> = {
  openai: new Set(), anthropic: new Set(), cursor: new Set(), openrouter: new Set(), lmstudio: new Set(),
};
const authChanges = new Map<AuthPreparationProvider, symbol>();

/**
 * Counts credential and billing changes made in this app session, so a parent
 * run can tell they happened while it waited. A change outside Mythra Code that
 * leaves every reported account field identical is not visible here; the
 * provider's own spawn-time checks still apply to that case.
 */
const authGenerations = new Map<Provider, number>();

export function providerAuthGeneration(provider: Provider): number {
  return authGenerations.get(provider) ?? 0;
}

export function noteProviderAuthChanged(provider: Provider): void {
  authGenerations.set(provider, providerAuthGeneration(provider) + 1);
}

export function providerAuthChanging(provider: AuthPreparationProvider): boolean {
  return authChanges.has(provider);
}

function providerName(provider: AuthPreparationProvider): string {
  return { openai: "OpenAI", anthropic: "Claude", cursor: "Cursor", openrouter: "OpenRouter", lmstudio: "LM Studio" }[provider];
}

/** Acquire synchronously before any turn/steer preparation await. */
export function beginProviderPreparation(provider: AuthPreparationProvider): () => void {
  if (authChanges.has(provider)) {
    throw new Error(`${providerName(provider)} billing or credentials are changing. Wait for that operation to finish before sending.`);
  }
  const token = Symbol(provider);
  preparations[provider].add(token);
  return () => { preparations[provider].delete(token); };
}

/**
 * Check immediately before a mutation, after any confirmation dialog. While
 * the change is open, new preparations are refused; the returned finish
 * reopens them. Pass `committed: true` only when billing or credentials may
 * actually have changed: that alone advances the generation and retires
 * allowances and approval cards. A refused or failed-before-writing attempt
 * passes false, so it revokes nothing. Finish is idempotent.
 */
export function beginProviderAuthChange(provider: AuthPreparationProvider): (committed: boolean) => void {
  if (preparations[provider].size) {
    throw new Error(`Wait for ${providerName(provider)} prompts to finish preparing before changing billing or credentials.`);
  }
  if (authChanges.has(provider)) {
    throw new Error(`${providerName(provider)} billing or credentials are already changing. Try again when that operation finishes.`);
  }
  const token = Symbol(provider);
  authChanges.set(provider, token);
  const modelProvider = provider === "anthropic" ? "claude" : provider;
  return (committed) => {
    if (authChanges.get(provider) !== token) return;
    // Advance before reopening, so no preparation admitted after the change
    // can hold the generation it retired.
    if (committed) noteProviderAuthChanged(modelProvider);
    authChanges.delete(provider);
  };
}

/**
 * Native failures that do not prove the credential store was left unchanged:
 * a keyring write that timed out can still land later. These are fixed
 * native messages (see provider_auth.rs `write_key`).
 */
function changeMayHaveLanded(reason: unknown): boolean {
  const text = safeErrorText(reason);
  return text.includes("OS credential store did not respond") || text.includes("The credential task failed");
}

/**
 * Run one billing/credential mutation under the change lock. Success counts
 * as a change unless `committed` says the native side made none (for example
 * choosing the billing already selected). A failure counts only when the
 * mutation reported a partial commit through `markCommitted`, or the native
 * error leaves the outcome unknown; a refusal (busy provider, invalid key)
 * changes nothing and keeps existing allowances.
 */
export async function changeProviderAuth<T>(
  provider: AuthPreparationProvider,
  change: (markCommitted: () => void) => Promise<T>,
  committed: (result: T) => boolean = () => true,
): Promise<T> {
  const finish = beginProviderAuthChange(provider);
  let partial = false;
  let landed = false;
  try {
    const result = await change(() => { partial = true; });
    landed = committed(result);
    return result;
  } catch (reason) {
    landed = partial || changeMayHaveLanded(reason);
    throw reason;
  } finally {
    finish(landed || partial);
  }
}

export interface ProviderAuthStatus {
  openai: ProviderKeyState;
  anthropic: ProviderKeyState;
  openaiBilling: ClaudeBilling | null;
  /** Null when the saved choice could not be read; it is never guessed. */
  claudeBilling: ClaudeBilling | null;
}

export const PROVIDER_API_LINKS = {
  openai: {
    keys: "https://platform.openai.com/api-keys",
    limits: "https://platform.openai.com/settings/organization/limits",
    docs: "https://learn.chatgpt.com/docs/app-server#2-log-in-with-an-api-key",
  },
  anthropic: {
    keys: "https://console.anthropic.com/settings/keys",
    limits: "https://console.anthropic.com/settings/limits",
    docs: "https://code.claude.com/docs/en/authentication",
    credits: "https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-and-team-plans",
  },
} as const;

/** Codex can run turns: signed in with ChatGPT or an OpenAI API key. */
export function codexAccountReady(account: Pick<Account, "type"> | null | undefined): boolean {
  return account?.type === "chatgpt" || account?.type === "apiKey";
}

/** Codex bills an OpenAI API key, so there is no subscription quota to show. */
export function codexUsesApiKey(account: Pick<Account, "type"> | null | undefined): boolean {
  return account?.type === "apiKey";
}

/** Claude turns bill an Anthropic API key instead of the subscription. */
export function claudeUsesApiKey(status: Pick<ClaudeRuntimeStatus, "billing"> | null | undefined): boolean {
  return status?.billing === "apiKey";
}

export function getProviderAuthStatus(): Promise<ProviderAuthStatus> {
  return invoke<ProviderAuthStatus>("provider_auth_status");
}

export interface ProviderBillingChoices {
  /** Null when the saved choice could not be read; it is never guessed. */
  openaiBilling: ClaudeBilling | null;
  claudeBilling: ClaudeBilling | null;
}

/**
 * The saved billing choices that native launches read, without touching the
 * OS credential store. Cheap enough to call before each billed start.
 */
export function getProviderBillingChoices(): Promise<ProviderBillingChoices> {
  return invoke<ProviderBillingChoices>("provider_billing_choices");
}

export async function saveProviderApiKey(provider: ApiKeyProvider, apiKey: string): Promise<void> {
  await changeProviderAuth(provider, () => invoke<void>("provider_api_key_save", { provider, apiKey }));
}

/** Resolves to a notice when a related sign-out could not be confirmed. */
export function removeProviderApiKey(provider: ApiKeyProvider): Promise<string | null> {
  return changeProviderAuth(provider, () => invoke<string | null>("provider_api_key_remove", { provider }));
}

/** Signs Codex in with the saved OpenAI key; this replaces a ChatGPT sign-in. */
export async function activateOpenAiApiKey(): Promise<void> {
  await changeProviderAuth("openai", () => invoke<void>("openai_api_key_use"));
}

/** Keep pending prompts out of the gap between these two native operations. */
export async function saveAndConnectOpenAiApiKey(apiKey: string): Promise<void> {
  await changeProviderAuth("openai", async (markCommitted) => {
    await invoke<void>("provider_api_key_save", { provider: "openai", apiKey });
    // The saved key changed even if connecting it fails below.
    markCommitted();
    try {
      await invoke<void>("openai_api_key_use");
    } catch (reason) {
      // The native command returns fixed messages that never contain the key.
      throw new Error(`The key was saved, but the Codex CLI couldn't connect it: ${safeErrorText(reason)} Use Connect saved key to retry; the billing choice has not changed.`);
    }
  });
}

/** Native returns whether the saved choice changed; re-choosing the current one is not a change. */
export async function setClaudeBilling(billing: ClaudeBilling): Promise<void> {
  await changeProviderAuth("anthropic", () => invoke<boolean>("claude_billing_set", { billing }), (changed) => changed !== false);
}

export async function setOpenAiBilling(billing: ClaudeBilling): Promise<void> {
  await changeProviderAuth("openai", () => invoke<boolean>("openai_billing_set", { billing }), (changed) => changed !== false);
}
