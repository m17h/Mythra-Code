// The app's keys in the OS credential store, for scripts/: which ones there are, and what an uninstall
// does to them (PLATFORM-043).
import {
  DEFAULT_ACCOUNT,
  GITHUB_ACCOUNT,
  keyringBackend,
  PROVIDER_KEY_ACCOUNTS,
  type SecretBackend,
} from "@mythra/voice";

/** Every entry the engine has, as main.ts opens them. */
export const KEY_ACCOUNTS: readonly string[] = [
  DEFAULT_ACCOUNT,
  ...Object.values(PROVIDER_KEY_ACCOUNTS),
  GITHUB_ACCOUNT,
];

export const keychainEntry = (identifier: string, account: string): SecretBackend =>
  keyringBackend({ service: identifier, account });
