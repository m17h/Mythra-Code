// OpenRouter's model list (M3.25, decisions/0010): the models that take tools, with their prices and
// context windows, from OpenRouter's models API. Fetched when the provider is detected (start-up and
// "Check again"), kept in memory and in a small file, so a restart or an offline start still has
// it. The file holds no secret.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isObject } from "../wire.ts";

export const OPENROUTER_API = "https://openrouter.ai/api/v1";

/** USD per million tokens. */
export interface OpenRouterPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface OpenRouterModel {
  id: string;
  label: string;
  contextWindow?: number;
  /** Takes image input. */
  images: boolean;
  /** Takes a reasoning effort. */
  reasoning: boolean;
  /** Null when OpenRouter lists no fixed price (missing, or variable): costs are then unknown. */
  price: OpenRouterPrice | null;
}

export interface OpenRouterCatalog {
  fetchedAt: string;
  /** "user": filtered by the key's account settings; "public": every model that takes tools. */
  source: "user" | "public";
  models: OpenRouterModel[];
}

export type CatalogErrorKind = "auth" | "network" | "format";

export class CatalogError extends Error {
  readonly kind: CatalogErrorKind;
  constructor(kind: CatalogErrorKind, message: string) {
    super(message);
    this.name = "CatalogError";
    this.kind = kind;
  }
}

/**
 * OpenRouter prices are USD per token, as strings; "-1" (or anything below 0) means the price
 * varies with the request. Per million tokens, rounded to a millionth of a dollar.
 * quirk: OPENROUTER-006
 */
export function perMillion(v: unknown): number | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 1e12) / 1e6;
}

function priceOf(p: Record<string, unknown>): OpenRouterPrice | null {
  const input = perMillion(p.prompt);
  const output = perMillion(p.completion);
  if (input === null || output === null) return null;
  // No cache price listed: cached input is counted at the full input price, never as free.
  return {
    input,
    output,
    cacheRead: perMillion(p.input_cache_read) ?? input,
    cacheWrite: perMillion(p.input_cache_write) ?? input,
  };
}

/** The models API's `data`, keeping only models that take tools, since Codex can't work without. */
export function parseCatalog(json: unknown): OpenRouterModel[] {
  const data = isObject(json) && Array.isArray(json.data) ? json.data : [];
  const out: OpenRouterModel[] = [];
  const seen = new Set<string>();
  for (const m of data) {
    if (!isObject(m) || typeof m.id !== "string" || m.id.trim() === "" || seen.has(m.id)) continue;
    const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    // quirk: OPENROUTER-006
    if (!params.includes("tools")) continue;
    seen.add(m.id);
    const arch = isObject(m.architecture) ? m.architecture : {};
    const inputs = Array.isArray(arch.input_modalities) ? arch.input_modalities : [];
    const context =
      typeof m.context_length === "number" && m.context_length > 0
        ? Math.floor(m.context_length)
        : undefined;
    const name = typeof m.name === "string" ? m.name.trim() : "";
    out.push({
      id: m.id,
      label: name || m.id,
      ...(context ? { contextWindow: context } : {}),
      images: inputs.includes("image"),
      reasoning: params.includes("reasoning"),
      price: isObject(m.pricing) ? priceOf(m.pricing) : null,
    });
  }
  return out;
}

export interface CatalogDeps {
  fetch: typeof fetch;
  /** `https://openrouter.ai/api/v1`; tests point it at a fake. */
  baseUrl: string;
  timeoutMs: number;
}

/** An error's words with the key taken out, should anything ever echo it. */
export function scrubKey(message: string, key: string): string {
  return key ? message.split(key).join("•••") : message;
}

async function getModels(
  deps: CatalogDeps,
  path: string,
  key: string | null,
): Promise<OpenRouterModel[]> {
  let res: Response;
  try {
    res = await deps.fetch(`${deps.baseUrl}${path}`, {
      headers: { accept: "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      signal: AbortSignal.timeout(deps.timeoutMs),
    });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new CatalogError("network", `OpenRouter's model list didn't load (${why})`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new CatalogError("auth", `OpenRouter didn't accept the key (HTTP ${res.status})`);
  }
  if (!res.ok) {
    throw new CatalogError("network", `OpenRouter's model list answered HTTP ${res.status}`);
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new CatalogError("format", "OpenRouter's model list wasn't JSON");
  }
  const models = parseCatalog(json);
  if (models.length === 0) {
    throw new CatalogError("format", "OpenRouter listed no models that take tools");
  }
  return models;
}

/**
 * With the key, the models its account allows (its provider, privacy and guardrail settings); when
 * that list can't be had for any reason but a refused key, every model that takes tools.
 * quirk: OPENROUTER-006
 */
export async function fetchCatalog(
  deps: CatalogDeps,
  key: string,
  now: Date,
): Promise<OpenRouterCatalog> {
  const fetchedAt = now.toISOString();
  try {
    return { fetchedAt, source: "user", models: await getModels(deps, "/models/user", key) };
  } catch (err) {
    if (err instanceof CatalogError && err.kind === "auth") {
      throw new CatalogError("auth", scrubKey(err.message, key));
    }
  }
  try {
    const models = await getModels(deps, "/models?supported_parameters=tools", null);
    return { fetchedAt, source: "public", models };
  } catch (err) {
    if (err instanceof CatalogError) throw new CatalogError(err.kind, scrubKey(err.message, key));
    throw err;
  }
}

function cachedPrice(p: unknown): OpenRouterPrice | null {
  if (!isObject(p)) return null;
  const [input, output, cacheRead, cacheWrite] = [p.input, p.output, p.cacheRead, p.cacheWrite];
  const rates = [input, output, cacheRead, cacheWrite];
  if (!rates.every((r) => typeof r === "number" && Number.isFinite(r) && r >= 0)) return null;
  return { input, output, cacheRead, cacheWrite } as OpenRouterPrice;
}

function cachedModel(m: unknown): OpenRouterModel | null {
  if (!isObject(m) || typeof m.id !== "string" || typeof m.label !== "string") return null;
  return {
    id: m.id,
    label: m.label,
    ...(typeof m.contextWindow === "number" && m.contextWindow > 0
      ? { contextWindow: m.contextWindow }
      : {}),
    images: m.images === true,
    reasoning: m.reasoning === true,
    price: cachedPrice(m.price),
  };
}

/** The list a previous run kept; null when there's none or it doesn't read. */
export function readCachedCatalog(file: string): OpenRouterCatalog | null {
  try {
    const doc = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    if (doc.v !== 1 || !Array.isArray(doc.models) || typeof doc.fetchedAt !== "string") return null;
    const models = doc.models.flatMap((m) => cachedModel(m) ?? []);
    if (models.length === 0) return null;
    return { fetchedAt: doc.fetchedAt, source: doc.source === "user" ? "user" : "public", models };
  } catch {
    return null;
  }
}

/** Written whole and renamed into place, so a crash never leaves half a file. */
export function writeCachedCatalog(file: string, c: OpenRouterCatalog): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify({ v: 1, ...c }));
  renameSync(tmp, file);
}
