// API-key billing for Claude (M3.32, decisions/0011): the key the user saved in Mythra, read from the
// OS keychain for each detection and each process and handed to Claude Code only as
// ANTHROPIC_API_KEY (env.ts). It never goes into argv, an event, a log or an error message, and a
// missing key is a refusal, never a fall-back to the user's sign-in.
// quirk: CLAUDE-001
import { createHash } from "node:crypto";
import type { AuthSource, BillingOptions, ProviderKeyInfo } from "@mythra/protocol";
import { checkApiKey, ProviderError } from "@mythra/provider-kit";
import type { ClaudeBilling } from "./billing.ts";

export const ANTHROPIC_API = "https://api.anthropic.com";
const KEY_LABEL = "Anthropic API key";
const GET_KEY_URL = "https://console.anthropic.com/settings/keys";
/** How the choice that isn't a key reads in Settings. */
const SIGN_IN_LABEL = "Your Claude sign-in";

export interface ClaudeKeyOptions {
  /** Reads the saved key (the OS keychain); null when there's none. */
  apiKey?: () => Promise<string | null>;
  /** Anthropic's API base, for the key check only (the CLI's own is never overridden). */
  apiBase?: string;
  fetch?: typeof fetch;
}

/** Who pays: the key, known by a short hash of it and never by the key itself. */
export const keyFingerprint = (key: string): string =>
  `claude:apiKey:${createHash("sha256").update(`mythra-anthropic-key\0${key}`).digest("hex").slice(0, 16)}`;

export const NO_KEY: AuthSource = { billing: "apiKey", label: "API key", fingerprint: "" };

export const keyInfo = (saved: boolean, rejected = false): ProviderKeyInfo => ({
  label: KEY_LABEL,
  saved,
  getKeyUrl: GET_KEY_URL,
  ...(rejected ? { rejected: true } : {}),
});

export const billingOptions = (selected: ClaudeBilling): BillingOptions => ({
  selected,
  signInLabel: SIGN_IN_LABEL,
});

/** The key's text taken out of a message, in case a process or a server echoed it. */
export const scrubKey = (message: string, key: string | undefined): string =>
  key ? message.split(key).join("•••") : message;

/** The saved key for a process under API-key billing. None is a refusal before anything starts. */
export async function requireKey(o: ClaudeKeyOptions): Promise<string> {
  const key = await o.apiKey?.();
  if (!key) {
    throw new ProviderError(
      "signedOut",
      "No Anthropic API key is saved. Add one in Settings › Providers, or switch Claude back to your Claude sign-in. Nothing was sent.",
    );
  }
  return key;
}

/**
 * One free GET of Anthropic's model list with the key: a refusal means the user has to replace it,
 * which Settings shows as "Key rejected". Anything else leaves the decision to the session's start.
 */
export async function keyRefusal(o: ClaudeKeyOptions, key: string): Promise<string | null> {
  const r = await checkApiKey({
    url: `${o.apiBase ?? ANTHROPIC_API}/v1/models?limit=1`,
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
    ...(o.fetch ? { fetch: o.fetch } : {}),
  });
  if (r.result !== "rejected") return null;
  return `Anthropic didn't accept the saved key (HTTP ${r.status}). Replace it in Settings › Providers.`;
}
