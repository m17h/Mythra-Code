// Codex on the user's own OpenAI API key (M3.32, decisions/0011), beside their ChatGPT sign-in. Both
// run on the user's `codex app-server` and shared CODEX_HOME: Mythra never runs `codex login`, never
// signs the user out and never writes auth.json or config.toml (CODEX-003, CODEX-005). A thread on
// the key names Mythra's own `mythra-openai` model provider in its own config, pointed at OpenAI's
// Responses API, with the key in one environment variable of that process, as OpenRouter does it;
// the agent's commands see that variable blank. Billed to the key, so cost estimates and spending
// limits apply, and it reports no plan limits.
// quirk: CODEX-062, CODEX-063
import { createHash } from "node:crypto";
import type { AuthSource, BillingChoice, ProviderKeyInfo } from "@mythra/protocol";
import {
  checkApiKey,
  type DetectContext,
  type DetectResult,
  ProviderError,
  type ProviderModel,
} from "@mythra/provider-kit";
import {
  type CodexAdapter,
  type CodexAdapterOptions,
  createCodexAdapter,
  MIN_CODEX_VERSION,
} from "../adapter.ts";
import { versionLess } from "../discovery.ts";
import type { CodexRoute } from "../route.ts";
import { isObject, type JsonObject } from "../wire.ts";

/** The `model_providers` id every thread on the key names: never a built-in id. quirk: CODEX-025 */
export const OPENAI_KEY_MODEL_PROVIDER = "mythra-openai";
/** The one variable that carries the key, in that app-server's environment only. */
export const OPENAI_KEY_ENV = "MYTHRA_OPENAI_API_KEY";
export const OPENAI_API = "https://api.openai.com/v1";
const KEY_LABEL = "OpenAI API key";
const GET_KEY_URL = "https://platform.openai.com/api-keys";
const SIGN_IN_LABEL = "Your ChatGPT sign-in";

export interface CodexBillingOptions
  extends Pick<
    CodexAdapterOptions,
    "command" | "serverFolder" | "homeDir" | "platform" | "clientVersion" | "supervisorOptions"
  > {
  /** Reads the saved key (the OS keychain), for each detection and each process start. */
  apiKey(): Promise<string | null>;
  /** OpenAI's API base, for the key check and every keyed thread's `base_url`. Tests use a fake. */
  apiBase?: string;
  fetch?: typeof fetch;
}

/** Who pays: the key, known by a short hash of it and never by the key itself. */
export function openAiKeyAuth(key: string): AuthSource {
  const hash = createHash("sha256").update(`mythra-openai-key\0${key}`).digest("hex");
  return { billing: "apiKey", label: "API key", fingerprint: `codex:apiKey:${hash.slice(0, 16)}` };
}

const NO_KEY: AuthSource = { billing: "apiKey", label: "API key", fingerprint: "" };

const keyInfo = (saved: boolean, rejected = false): ProviderKeyInfo => ({
  label: KEY_LABEL,
  saved,
  getKeyUrl: GET_KEY_URL,
  ...(rejected ? { rejected: true } : {}),
});

/**
 * What every thread on the key adds to its config. Codex sends the key only from the variable
 * `env_key` names. The ChatGPT-only services (connectors, remote plugins, memory jobs) run on the
 * sign-in and its plan, so they're off on the key.
 * quirk: CODEX-062, CODEX-063
 */
export function openAiKeyThreadConfig(baseUrl: string): JsonObject {
  return {
    model_providers: {
      [OPENAI_KEY_MODEL_PROVIDER]: {
        name: "OpenAI (API key)",
        base_url: baseUrl,
        env_key: OPENAI_KEY_ENV,
        wire_api: "responses",
      },
    },
    features: { apps: false, remote_plugin: false },
    apps: { _default: { enabled: false } },
    memories: { generate_memories: false },
    shell_environment_policy: { set: { [OPENAI_KEY_ENV]: "" } },
  };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const scrub = (text: string, key: string) => text.split(key).join("•••");

/**
 * Codex with a billing choice: the user's ChatGPT sign-in (the shared adapter, as before), or the
 * key. Detection and each open follow the choice they're given and never fall back to the other.
 */
export function createCodexBillingAdapter(o: CodexBillingOptions): CodexAdapter {
  const apiBase = o.apiBase ?? OPENAI_API;
  const common = {
    mode: "shared" as const,
    ...(o.command ? { command: o.command } : {}),
    ...(o.serverFolder ? { serverFolder: o.serverFolder } : {}),
    ...(o.homeDir ? { homeDir: o.homeDir } : {}),
    ...(o.platform ? { platform: o.platform } : {}),
    ...(o.clientVersion ? { clientVersion: o.clientVersion } : {}),
    ...(o.supervisorOptions ? { supervisorOptions: o.supervisorOptions } : {}),
  };
  // A thread run on the key, continued on the sign-in, moves back to Codex's built-in provider.
  const signIn = createCodexAdapter({ ...common, adopt: [OPENAI_KEY_MODEL_PROVIDER] });
  /** The models the key may use, from the key check; null when they couldn't be read. */
  let keyModels: Set<string> | null = null;

  const savedKey = async (): Promise<string> => {
    const key = await o.apiKey();
    if (!key) {
      throw new ProviderError(
        "signedOut",
        "No OpenAI API key is saved. Add one in Settings › Providers, or switch Codex back to your ChatGPT sign-in. Nothing was sent.",
      );
    }
    return key;
  };
  const route: CodexRoute = {
    modelProvider: OPENAI_KEY_MODEL_PROVIDER,
    env: async () => ({ [OPENAI_KEY_ENV]: await savedKey() }),
    thread: () => ({
      modelProvider: OPENAI_KEY_MODEL_PROVIDER,
      config: openAiKeyThreadConfig(apiBase),
    }),
    auth: async () => openAiKeyAuth(await savedKey()),
  };
  // Its own process and supervisor: the key's environment differs, and its pushes aren't the plan's.
  const keyed = createCodexAdapter({ ...common, route });
  const pick = (b: BillingChoice | undefined) => (b === "apiKey" ? keyed : signIn);

  /** One free GET of OpenAI's model list with the key; a refusal means the user must replace it. */
  async function checkKey(key: string): Promise<string | null> {
    const r = await checkApiKey({
      url: `${apiBase}/models`,
      headers: { authorization: `Bearer ${key}` },
      ...(o.fetch ? { fetch: o.fetch } : {}),
    });
    if (r.result === "rejected") {
      return `OpenAI didn't accept the saved key (HTTP ${r.status}). Replace it in Settings › Providers.`;
    }
    if (r.result === "accepted") {
      const data = isObject(r.body) && Array.isArray(r.body.data) ? r.body.data : [];
      const ids = data.flatMap((m) => (isObject(m) && typeof m.id === "string" ? [m.id] : []));
      keyModels = ids.length ? new Set(ids) : null;
    }
    return null;
  }

  async function detectKey(ctx: DetectContext, key: string | null): Promise<DetectResult> {
    let found: { path: string; version: string | null };
    try {
      found = await signIn.locate(ctx);
    } catch (err) {
      const e = err as ProviderError;
      const missing = e.code === "notInstalled" && !/didn't start/.test(e.message);
      return { status: missing ? "notInstalled" : "error", error: e.message };
    }
    const base = { binaryPath: found.path, ...(found.version ? { version: found.version } : {}) };
    if (found.version && versionLess(found.version, MIN_CODEX_VERSION)) {
      return { status: "tooOld", ...base };
    }
    // No key isn't a fault: the user chose API-key billing and has to give Mythra the key.
    if (!key) return { status: "needsSetup", ...base, auth: NO_KEY, apiKey: keyInfo(false) };
    const auth = openAiKeyAuth(key);
    const refused = await checkKey(key);
    if (refused) {
      return { status: "error", ...base, auth, error: refused, apiKey: keyInfo(true, true) };
    }
    return { status: "ready", ...base, auth, apiKey: keyInfo(true) };
  }

  return {
    ...signIn,

    async detect(ctx): Promise<DetectResult> {
      const billing = ctx.billing ?? "subscription";
      let key: string | null;
      try {
        key = await o.apiKey();
      } catch (err) {
        return { status: "error", error: message(err) };
      }
      const offer = { billingOptions: { selected: billing, signInLabel: SIGN_IN_LABEL } };
      if (billing === "subscription") {
        return { ...(await signIn.detect(ctx)), ...offer, apiKey: keyInfo(key !== null) };
      }
      const d = await detectKey(ctx, key);
      return { ...d, ...(d.error && key ? { error: scrub(d.error, key) } : {}), ...offer };
    },

    // The list is Codex's own, the same on either billing. On the key, only the models it may use.
    async models(ctx): Promise<ProviderModel[]> {
      const all = await signIn.models(ctx);
      if (ctx.billing !== "apiKey" || !keyModels) return all;
      const allowed = all.filter((m) => keyModels?.has(m.id));
      return allowed.length ? allowed : all;
    },

    open: (opts) => pick(opts.billing).open(opts),
    resume: (id, opts) => pick(opts.billing).resume(id, opts),

    // Plan limits belong to the sign-in; a key has none. quirk: CODEX-028
    rateLimits: (ctx) =>
      ctx.billing === "apiKey" ? Promise.resolve(null) : signIn.rateLimits(ctx),
    limits: {
      read: (ctx) => {
        if (ctx.billing === "apiKey") return Promise.resolve(null);
        return signIn.limits?.read(ctx) ?? Promise.resolve(null);
      },
      subscribe: (listener) => signIn.supervisor.limits.subscribe(listener),
    },

    // Both processes run the one program.
    ...(signIn.updates
      ? {
          updates: {
            ...signIn.updates,
            release: async () => {
              await Promise.all([signIn.supervisor.stopIdle(), keyed.supervisor.stopIdle()]);
            },
          },
        }
      : {}),

    async dispose() {
      await signIn.dispose();
      await keyed.dispose();
    },
  };
}
