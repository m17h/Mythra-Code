// Prepaid credits a provider reports for the key Mythra bills (OpenRouter's, M3.34). An adapter only
// passes on what the provider said; the engine keeps the last read and serves it on the `usage`
// topic (protocol ProviderCredits). Reads are free (no model request) and done on demand: when the
// user opens the Usage page and after a turn on the provider ends. The source an adapter offers is
// `ProviderCreditsSource` (adapter.ts).

export interface CreditsReport {
  /** USD left to spend, as the provider reported it: the lower of the two bounds it reports. */
  remainingUsd: number;
  /** Which bound that is: the key's own spending limit, or the account's balance. */
  bound: "key" | "account";
  /**
   * What `remainingUsd` is out of: the key's limit, or every credit bought on the account, so a
   * client can show what's used (M3.37). Absent: the provider didn't say.
   */
  totalUsd?: number;
  /** When the key's limit starts over, if it's the bound and it does. */
  resets?: "daily" | "weekly" | "monthly";
}
