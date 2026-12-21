// The ProviderPort over provider-kit adapters. The engine only sees this port; which adapters exist
// (Claude, Codex, the scripted fake) is the caller's choice, so core never imports a provider.
import { homedir } from "node:os";
import type { BillingChoice, ModelInfo, ProviderId, ProviderInfo } from "@mythra/protocol";
import {
  type DetectContext,
  isProviderError,
  type OpenOptions,
  type ProcessLauncher,
  type ProviderAdapter,
  toProtocolCapabilities,
} from "@mythra/provider-kit";
import type { ProviderPort } from "./ports.ts";

export interface AdapterProviderOptions {
  adapters: Partial<Record<ProviderId, ProviderAdapter>>;
  launcher: ProcessLauncher;
  /** The provider child environment, already scrubbed (`buildProviderEnv`). */
  env: Record<string, string>;
  minVersion?: Partial<Record<ProviderId, string>>;
}

export interface AdapterProviderPort extends ProviderPort {
  /** Re-runs passive detection (startup and `providers.refresh`). */
  refresh(provider?: ProviderId): Promise<void>;
  setBilling(choices: Partial<Record<ProviderId, BillingChoice>>): void;
}

export function createAdapterProviderPort(o: AdapterProviderOptions): AdapterProviderPort {
  const infos = new Map<ProviderId, ProviderInfo>();
  // The user's choice per provider (settings); a provider without one bills its sign-in.
  let billing: Partial<Record<ProviderId, BillingChoice>> = {};
  const ctx = (provider: ProviderId): DetectContext => ({
    env: process.env,
    platform: process.platform,
    homeDir: homedir(),
    launcher: o.launcher,
    ...(billing[provider] ? { billing: billing[provider] } : {}),
  });
  const entries = () =>
    Object.entries(o.adapters).filter((e): e is [ProviderId, ProviderAdapter] => !!e[1]);
  // The first full detection; later refreshes keep the last result visible while they run.
  let first: Promise<void> | null = null;

  async function detect(only?: ProviderId): Promise<void> {
    for (const [id, adapter] of entries()) {
      if (only && only !== id) continue;
      const d = await adapter.detect(ctx(id));
      const auth = d.auth ?? { billing: "unknown" as const, label: "Unknown", fingerprint: "" };
      const models = d.status === "ready" ? await adapter.models(ctx(id)) : [];
      const model = models.find((m) => m.default)?.id ?? models[0]?.id ?? "";
      infos.set(id, {
        id,
        displayName: adapter.displayName,
        ...(adapter.logo === undefined ? {} : { logo: adapter.logo }),
        status: d.status,
        ...(d.version === undefined ? {} : { version: d.version }),
        minVersion: o.minVersion?.[id] ?? "0.0.0",
        ...(d.binaryPath === undefined ? {} : { binaryPath: d.binaryPath }),
        auth,
        isolated: false,
        capabilities: {
          ...toProtocolCapabilities(adapter.capabilities(model, auth)),
          ...(adapter.credits ? { credits: true } : {}),
        },
        ...(d.error === undefined ? {} : { error: d.error }),
        ...(d.apiKey === undefined ? {} : { apiKey: d.apiKey }),
        ...(d.billingOptions === undefined ? {} : { billingOptions: d.billingOptions }),
      });
    }
  }

  return {
    info: (provider) => infos.get(provider) ?? null,

    whenDetected: () => first ?? Promise.resolve(),

    setBilling(choices) {
      billing = { ...choices };
    },

    refresh(only) {
      const run = detect(only);
      if (!only && !first) first = run.catch(() => {});
      return run;
    },

    async open(req) {
      const adapter = o.adapters[req.provider];
      if (!adapter) throw new Error(`no adapter for ${req.provider}`);
      const bills = req.billing ?? billing[req.provider];
      const opts: OpenOptions = {
        ...(bills ? { billing: bills } : {}),
        cwd: req.cwd,
        model: req.model,
        effort: req.effort,
        permissionMode: req.permissionMode,
        env: o.env,
        launcher: o.launcher,
        onSessionEvent: req.onSessionEvent,
        ...(req.mcpServers?.length ? { mcpServers: req.mcpServers } : {}),
        ...(req.instructions?.length ? { instructions: req.instructions } : {}),
        ...(req.skillRoots?.length ? { skillRoots: req.skillRoots } : {}),
        ...(req.ephemeral ? { ephemeral: true } : {}),
      };
      if (req.resumeSessionId) {
        try {
          return { session: await adapter.resume(req.resumeSessionId, opts) };
        } catch (err) {
          // The provider lost the session: start a new one. Native history is only for resume.
          if (!isProviderError(err, "resumeFailed")) throw err;
        }
      }
      return { session: await adapter.open(opts) };
    },

    limitProviders: () => entries().flatMap(([id, a]) => (a.limits ? [id] : [])),

    async readLimits(provider) {
      const source = o.adapters[provider]?.limits;
      return source ? source.read(ctx(provider)) : null;
    },

    creditProviders: () => entries().flatMap(([id, a]) => (a.credits ? [id] : [])),

    async readCredits(provider) {
      const source = o.adapters[provider]?.credits;
      return source ? source.read(ctx(provider)) : null;
    },

    onLimits(listener) {
      const offs = entries().flatMap(([id, a]) =>
        a.limits ? [a.limits.subscribe((r) => listener(id, r))] : [],
      );
      return () => {
        for (const off of offs) off();
      };
    },

    async models(provider): Promise<ModelInfo[]> {
      const adapter = o.adapters[provider];
      if (!adapter) return [];
      return (await adapter.models(ctx(provider))).map((m) => ({ ...m, provider }));
    },
  };
}
