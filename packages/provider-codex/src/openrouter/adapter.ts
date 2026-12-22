// OpenRouter as a provider of its own (M3.25, decisions/0010). It runs on the user's
// `codex app-server`, with OpenRouter as the model provider in each thread's own config (never in
// the user's config.toml, quirk: CODEX-005) and the key the user gave Mythra (the dictation key:
// one keychain entry) in one environment variable of that process. Billed to that key, so cost
// estimates and spending limits apply; it reports no plan limits.
import { createHash } from "node:crypto";
import type { AuthSource, ProviderKeyInfo } from "@mythra/protocol";
import {
  checkApiKey,
  type DetectResult,
  type KeyCheck,
  type ProviderAdapter,
  ProviderError,
  type ProviderModel,
} from "@mythra/provider-kit";
import {
  type CodexAdapterOptions,
  codexCapabilities,
  createCodexAdapter,
  MIN_CODEX_VERSION,
} from "../adapter.ts";
import { versionLess } from "../discovery.ts";
import type { CodexRoute } from "../route.ts";
import type { JsonObject } from "../wire.ts";
import {
  CatalogError,
  fetchCatalog,
  OPENROUTER_API,
  type OpenRouterCatalog,
  type OpenRouterModel,
  readCachedCatalog,
  scrubKey,
  writeCachedCatalog,
} from "./catalog.ts";
import { readCredits } from "./credits.ts";

/**
 * The `model_providers` id every OpenRouter thread names: Mythra's own, so it never collides with
 * an `openrouter` entry in the user's config.toml or an id Codex reserves. quirk: OPENROUTER-005
 */
export const OPENROUTER_MODEL_PROVIDER = "mythra-openrouter";
/** The one variable that carries the key, in the app-server's environment only. */
export const OPENROUTER_KEY_ENV = "MYTHRA_OPENROUTER_API_KEY";
const KEY_LABEL = "OpenRouter API key";
/** How the payer reads beside the provider's name ("OpenRouter · API key"), as Codex's key does. */
const AUTH_LABEL = "API key";
const GET_KEY_URL = "https://openrouter.ai/settings/keys";
/** The efforts OpenRouter maps for every reasoning model. quirk: OPENROUTER-007 */
const EFFORTS = ["low", "medium", "high"];

export interface OpenRouterKey {
  /** The saved key, or null when there's none. */
  key: string | null;
  /** Shown beside the key in Settings: who else uses it, what saving or removing it changes. */
  note?: string;
}

export interface OpenRouterAdapterOptions
  extends Pick<
    CodexAdapterOptions,
    "command" | "serverFolder" | "homeDir" | "platform" | "clientVersion" | "supervisorOptions"
  > {
  /** Reads the saved key (the OS keychain), for each detection and each process start. */
  key(): Promise<OpenRouterKey>;
  /** Where the model list is kept between runs (a file in the engine's data folder). */
  cacheFile?: string;
  /** OpenRouter's API base, for the models API and every thread's `base_url`. Tests use a fake. */
  apiBase?: string;
  fetch?: typeof fetch;
  /** The models API's time limit (default 15 s). */
  timeoutMs?: number;
  /** With a list in hand, how long detection waits for a fresh one (default 2.5 s). */
  quickMs?: number;
}

export interface OpenRouterAdapter extends ProviderAdapter {
  /** The model list in use, with OpenRouter's prices (cost estimates, spending limits). */
  catalog(): OpenRouterCatalog | null;
  dispose(): Promise<void>;
}

/** Who pays: the key, known by a short hash of it and never by the key itself. */
export function keyAuth(key: string): AuthSource {
  const hash = createHash("sha256").update(`mythra-openrouter-key\0${key}`).digest("hex");
  return { billing: "apiKey", label: AUTH_LABEL, fingerprint: `openrouter:${hash.slice(0, 16)}` };
}

const NO_KEY: AuthSource = { billing: "apiKey", label: AUTH_LABEL, fingerprint: "" };

/**
 * What every OpenRouter thread adds to its config. Codex sends the key only from the variable
 * `env_key` names; commands the agent runs see that variable blanked.
 * quirk: OPENROUTER-001, OPENROUTER-002, OPENROUTER-004, OPENROUTER-005
 */
export function openRouterThreadConfig(baseUrl: string, contextWindow?: number): JsonObject {
  return {
    model_providers: {
      [OPENROUTER_MODEL_PROVIDER]: {
        name: "OpenRouter",
        base_url: baseUrl,
        env_key: OPENROUTER_KEY_ENV,
        wire_api: "responses",
        http_headers: { "X-Title": "Mythra Code" },
      },
    },
    // ChatGPT connectors, remote plugins, goals, image generation and OpenAI's hosted web search
    // are OpenAI services: off, so their tools never reach another model.
    features: { apps: false, remote_plugin: false, goals: false, image_generation: false },
    apps: { _default: { enabled: false } },
    web_search: "disabled",
    shell_environment_policy: { set: { [OPENROUTER_KEY_ENV]: "" } },
    // Codex has no metadata for OpenRouter's models; the real window keeps compaction right.
    ...(contextWindow ? { model_context_window: contextWindow } : {}),
  };
}

function toProviderModel(m: OpenRouterModel): ProviderModel {
  return {
    id: m.id,
    label: m.label,
    ...(m.reasoning ? { efforts: EFFORTS } : {}),
    ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
    pricingKey: m.id,
  };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `p`, or `fallback` once `ms` have passed; `p` itself runs on. */
function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    timer.unref?.();
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

export function createOpenRouterAdapter(o: OpenRouterAdapterOptions): OpenRouterAdapter {
  const apiBase = o.apiBase ?? OPENROUTER_API;
  const deps = {
    fetch: o.fetch ?? globalThis.fetch,
    baseUrl: apiBase,
    timeoutMs: o.timeoutMs ?? 15_000,
  };
  let catalog: OpenRouterCatalog | null = o.cacheFile ? readCachedCatalog(o.cacheFile) : null;
  const find = (id: string) => catalog?.models.find((m) => m.id === id);

  const savedKey = async (): Promise<string> => {
    const { key } = await o.key();
    if (!key) {
      throw new ProviderError(
        "signedOut",
        "No OpenRouter key is saved. Add one in Settings › Providers.",
      );
    }
    return key;
  };

  const route: CodexRoute = {
    modelProvider: OPENROUTER_MODEL_PROVIDER,
    env: async () => ({ [OPENROUTER_KEY_ENV]: await savedKey() }),
    thread: (opts) => ({
      modelProvider: OPENROUTER_MODEL_PROVIDER,
      config: openRouterThreadConfig(apiBase, find(opts.model)?.contextWindow),
    }),
    auth: async () => keyAuth(await savedKey()),
  };

  const codex = createCodexAdapter({
    mode: "shared",
    route,
    ...(o.command ? { command: o.command } : {}),
    ...(o.serverFolder ? { serverFolder: o.serverFolder } : {}),
    ...(o.homeDir ? { homeDir: o.homeDir } : {}),
    ...(o.platform ? { platform: o.platform } : {}),
    ...(o.clientVersion ? { clientVersion: o.clientVersion } : {}),
    ...(o.supervisorOptions ? { supervisorOptions: o.supervisorOptions } : {}),
  });

  /**
   * Refreshes the model list with the key; an older list stays in use if this one fails. A refused
   * key answers `refused`, whatever list is kept.
   */
  async function refresh(key: string): Promise<{ error: string; refused?: true } | null> {
    try {
      catalog = await fetchCatalog(deps, key, new Date());
    } catch (err) {
      const why = scrubKey(message(err), key);
      if (err instanceof CatalogError && err.kind === "auth") return { error: why, refused: true };
      return catalog ? null : { error: why };
    }
    if (o.cacheFile) {
      try {
        writeCachedCatalog(o.cacheFile, catalog);
      } catch {
        // The list is in memory; the next start fetches it again.
      }
    }
    return null;
  }

  return {
    id: "openrouter",
    displayName: "OpenRouter",
    logo: "openrouter",

    async detect(ctx): Promise<DetectResult> {
      let found: { path: string; version: string | null };
      try {
        found = await codex.locate(ctx);
      } catch (err) {
        const e = err as ProviderError;
        return {
          status:
            e.code === "notInstalled" && !/didn't start/.test(e.message) ? "notInstalled" : "error",
          error: `OpenRouter runs on Codex. ${e.message}`,
        };
      }
      const base = { binaryPath: found.path, ...(found.version ? { version: found.version } : {}) };
      if (found.version && versionLess(found.version, MIN_CODEX_VERSION)) {
        return { status: "tooOld", ...base };
      }
      let saved: OpenRouterKey;
      try {
        saved = await o.key();
      } catch (err) {
        return { status: "error", ...base, error: message(err) };
      }
      const apiKey = (has: boolean): ProviderKeyInfo => ({
        label: KEY_LABEL,
        saved: has,
        getKeyUrl: GET_KEY_URL,
        ...(saved.note ? { note: saved.note } : {}),
      });
      // No key isn't a fault: the provider needs one from the user first.
      if (!saved.key) return { status: "needsSetup", ...base, auth: NO_KEY, apiKey: apiKey(false) };
      const auth = keyAuth(saved.key);
      // The key's own details, one free GET beside the model list's, tell a refused key apart.
      // quirk: OPENROUTER-009
      const checking = checkApiKey({
        url: `${apiBase}/key`,
        headers: { authorization: `Bearer ${saved.key}` },
        fetch: deps.fetch,
        timeoutMs: deps.timeoutMs,
      });
      const fetching = refresh(saved.key);
      // Every provider's first detection is awaited before a send right after start-up, so with a
      // list in hand a slow network doesn't hold it up: the kept list answers, the fetches go on.
      const kept = catalog !== null;
      const quick = <T>(p: Promise<T>, late: T) => (kept ? within(p, o.quickMs ?? 2_500, late) : p);
      const [check, problem] = await Promise.all([
        quick<KeyCheck>(checking, { result: "unknown" }),
        quick(fetching, null),
      ]);
      if (check.result === "rejected" || problem?.refused) {
        const why =
          check.result === "rejected"
            ? `OpenRouter didn't accept the saved key (HTTP ${check.status})`
            : problem?.error;
        return {
          status: "error",
          ...base,
          auth,
          apiKey: { ...apiKey(true), rejected: true },
          error: `${why}. Replace it in Settings › Providers.`,
        };
      }
      if (problem)
        return { status: "error", ...base, auth, apiKey: apiKey(true), error: problem.error };
      return { status: "ready", ...base, auth, apiKey: apiKey(true) };
    },

    // Never fetches: detection keeps the list current ("Check again" refreshes it).
    models: async () => (catalog?.models ?? []).map(toProviderModel),

    // quirk: CODEX-053
    capabilities: (model) => codexCapabilities({ images: find(model)?.images ?? true }),

    open: (opts) => codex.open(opts),
    resume: (sessionId, opts) => codex.resume(sessionId, opts),

    // What's left on the key: read when the Usage page opens and after a turn here ends.
    credits: {
      read: async () => {
        const { key } = await o.key();
        if (!key) return null;
        try {
          return await readCredits(deps, key);
        } catch (err) {
          throw new Error(scrubKey(message(err), key));
        }
      },
    },

    // It runs on Codex, so Codex's update is its own.
    ...(codex.updates ? { updates: codex.updates } : {}),

    catalog: () => catalog,
    dispose: () => codex.dispose(),
  };
}
