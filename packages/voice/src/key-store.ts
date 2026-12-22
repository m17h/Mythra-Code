// Where the voice API key lives: the OS credential store (Windows Credential Manager, macOS
// Keychain, Secret Service on Linux) through @napi-rs/keyring. Every secret Mythra
// stores is there, an entry each: this key, the providers' API keys and the GitHub sign-in. The native module is imported lazily, so an engine whose bundle lacks it still starts and only
// voice reports `keychain` errors.
import { VoiceError } from "./errors.ts";

export type VoiceProvider = "openai" | "openrouter";

/** Raw access to one credential. Only this package reads it; nothing here hands it to the UI. */
export interface SecretBackend {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
  /** True if something was deleted. */
  remove(): Promise<boolean>;
}

export interface KeyringOptions {
  /** Credential target/service name. Give each app identity its own (dev, beta, release). */
  readonly service: string;
  readonly account?: string;
}

export const DEFAULT_ACCOUNT = "voice-api-key";

interface KeyringEntry {
  getPassword(): Promise<string | null>;
  setPassword(password: string): Promise<void>;
  deleteCredential(): Promise<boolean>;
}

/** The OS credential store. */
export function keyringBackend(opts: KeyringOptions): SecretBackend {
  let entry: Promise<KeyringEntry> | undefined;
  const open = (): Promise<KeyringEntry> => {
    entry ??= import("@napi-rs/keyring").then(
      (m) => new m.AsyncEntry(opts.service, opts.account ?? DEFAULT_ACCOUNT),
    );
    entry.catch(() => {
      entry = undefined; // let a later call try again
    });
    return entry;
  };
  const guard = async <T>(what: string, fn: (e: KeyringEntry) => Promise<T>): Promise<T> => {
    try {
      return await fn(await open());
    } catch (err) {
      // The native error text names the service, never the secret; keep only its first line.
      const reason = err instanceof Error ? (err.message.split("\n")[0] ?? "") : "unknown error";
      throw new VoiceError("keychain", `Credential store ${what} failed: ${reason}`);
    }
  };
  return {
    read: () => guard("read", (e) => e.getPassword()),
    write: (value) => guard("write", (e) => e.setPassword(value)),
    remove: () => guard("delete", (e) => e.deleteCredential()),
  };
}

/** In-memory backend for tests and for platforms without a credential store. */
export function memoryBackend(initial: string | null = null): SecretBackend {
  let value = initial;
  return {
    read: async () => value,
    write: async (v) => {
      value = v;
    },
    remove: async () => {
      const had = value !== null;
      value = null;
      return had;
    },
  };
}

export interface StoredKey {
  readonly provider: VoiceProvider;
  readonly key: string;
}

const MAX_KEY_LENGTH = 512;

/** Reject obviously wrong input before it reaches the credential store. */
export function validateKey(provider: string, key: string): StoredKey {
  if (provider !== "openai" && provider !== "openrouter") {
    throw new VoiceError("badRequest", `Unknown voice provider: ${provider}`);
  }
  return { provider, key: validateApiKey(key) };
}

/** The stored form is a small JSON document, so the provider travels with the key. */
export function encodeStored(k: StoredKey): string {
  return JSON.stringify({ v: 1, provider: k.provider, key: k.key });
}

/** Null when nothing usable is stored (absent, or written by something else). */
export function decodeStored(raw: string | null): StoredKey | null {
  if (raw === null) return null;
  try {
    const doc = JSON.parse(raw) as { v?: unknown; provider?: unknown; key?: unknown };
    if (doc.v !== 1 || typeof doc.key !== "string" || doc.key.length === 0) return null;
    if (doc.provider !== "openai" && doc.provider !== "openrouter") return null;
    return { provider: doc.provider, key: doc.key };
  } catch {
    return null;
  }
}

/** What the shared entry holds, for the engine's OpenRouter provider. */
export interface OpenRouterKeyRead {
  /** The OpenRouter key, or null when the entry holds none (or an OpenAI key). */
  readonly key: string | null;
  /** The service dictation uses now, if any. */
  readonly dictation: VoiceProvider | null;
}

/**
 * The OpenRouter provider (M3.25, decisions/0010) runs on the same key as dictation: one keychain
 * entry. This is the only way a key leaves this package, and only an OpenRouter one: the engine
 * puts it in one child process's environment, never in a reply, an event, a log or an error.
 */
export async function readOpenRouterKey(backend: SecretBackend): Promise<OpenRouterKeyRead> {
  const stored = decodeStored(await backend.read());
  return {
    key: stored?.provider === "openrouter" ? stored.key : null,
    dictation: stored?.provider ?? null,
  };
}

/**
 * The API keys Claude and Codex can bill (M3.32, decisions/0011): one keychain entry per provider,
 * under the build's own service and apart from the dictation key, so removing one never touches
 * another. The engine reads a key only to hand it to that provider's process.
 */
export const PROVIDER_KEY_ACCOUNTS = { claude: "claude-api-key", codex: "codex-api-key" } as const;
export type KeyedProvider = keyof typeof PROVIDER_KEY_ACCOUNTS;

/** Mythra's sign-in to GitHub (decisions/0017, 7), under the build's own service like the keys. */
export const GITHUB_ACCOUNT = "github-token";

/** A pasted key, trimmed; obviously wrong text is refused before it reaches the keychain. */
export function validateApiKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length === 0) throw new VoiceError("badRequest", "The API key is empty");
  if (trimmed.length > MAX_KEY_LENGTH)
    throw new VoiceError("badRequest", "The API key is too long");
  if (/\s/.test(trimmed)) throw new VoiceError("badRequest", "The API key contains whitespace");
  return trimmed;
}

/** The saved key, or null when the entry holds none (absent, or written by something else). */
export async function readProviderKey(backend: SecretBackend): Promise<string | null> {
  const raw = await backend.read();
  if (raw === null) return null;
  try {
    const doc = JSON.parse(raw) as { v?: unknown; kind?: unknown; key?: unknown };
    const ok = doc.v === 1 && doc.kind === "providerKey" && typeof doc.key === "string";
    return ok && doc.key ? (doc.key as string) : null;
  } catch {
    return null;
  }
}

export async function saveProviderKey(backend: SecretBackend, key: string): Promise<void> {
  await backend.write(JSON.stringify({ v: 1, kind: "providerKey", key: validateApiKey(key) }));
}
