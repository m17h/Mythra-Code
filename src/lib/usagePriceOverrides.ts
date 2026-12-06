import { finiteRate } from "./usageLedger";
import { normalizedServiceTier } from "./usageEvidence";
import { loadStored, storeValue } from "./storage";

/**
 * Custom per-model prices for the Usage page, in USD per 1M tokens. Each
 * entry names its provider, model and service tier as separate fields, so a
 * model id that itself contains `:` or `@` can never collide with another
 * model's tier. Anything not set here is priced automatically; removing an
 * entry is "Reset to automatic".
 *
 * Stored shape: `{ schemaVersion: 2, entries: [{ provider, model, tier, input, output, cacheRead?, cacheWrite? }] }`.
 * Version 1 was a record keyed `provider:model` with `@tier` appended for a
 * non-standard tier; it is read once and rewritten on the next save.
 */
export const USAGE_PRICE_OVERRIDES_KEY = "kiwi.usagePriceOverrides";

export interface UsagePriceOverride {
  input: number;
  output: number;
  /** Missing: cache reads bill at the input rate. */
  cacheRead?: number;
  /** Missing: cache writes bill at the input rate. */
  cacheWrite?: number;
}

export interface UsagePriceOverrideEntry extends UsagePriceOverride {
  provider: string;
  model: string;
  /** Normalized service tier; "standard" when none. */
  tier: string;
}

/** Keyed by `priceKey(provider, model, tier)`. */
export type UsagePriceOverrides = ReadonlyMap<string, UsagePriceOverrideEntry>;

interface PersistedOverrides { schemaVersion: 2; entries: UsagePriceOverrideEntry[] }

const MAX_OVERRIDES = 400;
/** Tiers version 1 could have appended as `@tier` (already normalized). */
const LEGACY_TIERS = new Set(["fast", "flex", "batch", "ultrafast", "scale"]);
const listeners = new Set<() => void>();
let cache: UsagePriceOverrides | null = null;
let revision = 0;

export function normalizedPriceTier(tier: string | undefined): string {
  return normalizedServiceTier(tier) ?? "standard";
}

/** The one identity of a (provider, model, tier) price; unambiguous for any id. */
export function priceKey(provider: string, model: string, tier: string): string {
  return JSON.stringify([provider, model, normalizedPriceTier(tier)]);
}

function cleanPrice(record: Record<string, unknown>): UsagePriceOverride | null {
  const input = finiteRate(record.input);
  const output = finiteRate(record.output);
  if (input === undefined || output === undefined) return null;
  const cacheRead = finiteRate(record.cacheRead);
  const cacheWrite = finiteRate(record.cacheWrite);
  return { input, output, ...(cacheRead !== undefined ? { cacheRead } : {}), ...(cacheWrite !== undefined ? { cacheWrite } : {}) };
}

function cleanEntry(raw: unknown): UsagePriceOverrideEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const { provider, model, tier } = record;
  if (typeof provider !== "string" || !/^[a-z0-9._-]{1,80}$/i.test(provider) || typeof model !== "string" || !model || model.length > 200
    || (tier !== undefined && typeof tier !== "string")) return null;
  const price = cleanPrice(record);
  return price ? { provider, model, tier: normalizedPriceTier(tier as string | undefined), ...price } : null;
}

/** Version 1 keys: `provider:model`, plus `@tier` only for a known non-standard tier. */
function legacyEntry(key: string, raw: unknown): UsagePriceOverrideEntry | null {
  const separator = key.indexOf(":");
  if (separator <= 0 || !raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rest = key.slice(separator + 1);
  const at = rest.lastIndexOf("@");
  const suffix = at > 0 ? rest.slice(at + 1) : "";
  const tiered = LEGACY_TIERS.has(suffix);
  return cleanEntry({ ...(raw as Record<string, unknown>), provider: key.slice(0, separator), model: tiered ? rest.slice(0, at) : rest, tier: tiered ? suffix : "standard" });
}

function parse(raw: unknown): UsagePriceOverrides {
  const result = new Map<string, UsagePriceOverrideEntry>();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;
  const value = raw as Partial<PersistedOverrides> & Record<string, unknown>;
  const entries = value.schemaVersion === 2 && Array.isArray(value.entries)
    ? value.entries.map(cleanEntry)
    : Object.entries(value).map(([key, entry]) => legacyEntry(key, entry));
  for (const entry of entries.slice(0, MAX_OVERRIDES)) if (entry) result.set(priceKey(entry.provider, entry.model, entry.tier), entry);
  return result;
}

export function usagePriceOverrides(): UsagePriceOverrides {
  cache ??= parse(loadStored<unknown>(USAGE_PRICE_OVERRIDES_KEY, {}));
  return cache;
}

export function usagePriceOverridesRevision(): number { return revision; }

export function subscribeUsagePriceOverrides(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function save(next: Map<string, UsagePriceOverrideEntry>): void {
  revision += 1;
  cache = next;
  storeValue<PersistedOverrides>(USAGE_PRICE_OVERRIDES_KEY, { schemaVersion: 2, entries: [...next.values()].slice(0, MAX_OVERRIDES) });
  for (const listener of listeners) listener();
}

export function setUsagePriceOverride(target: { provider: string; model: string; tier: string }, price: UsagePriceOverride): void {
  const clean = cleanEntry({ ...price, provider: target.provider, model: target.model, tier: target.tier });
  if (!clean) return;
  const next = new Map(usagePriceOverrides());
  next.set(priceKey(clean.provider, clean.model, clean.tier), clean);
  save(next);
}

/** Reset to automatic. */
export function clearUsagePriceOverride(key: string): void {
  const current = usagePriceOverrides();
  if (!current.has(key)) return;
  const next = new Map(current);
  next.delete(key);
  save(next);
}
