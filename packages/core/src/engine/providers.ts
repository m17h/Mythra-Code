// The ProviderPort over provider-kit adapters. The engine only sees this port; which adapters exist
// (Claude, Codex, the scripted fake) is the caller's choice, so core never imports a provider.
// A provider that can run more than one sign-in (M3.38) runs an extra one from its own folder: the
// account's folder variable is the only thing that changes, and main runs exactly as before.
import { homedir } from "node:os";
import {
  type BillingChoice,
  MAIN_ACCOUNT,
  type ModelInfo,
  type ProviderAccount,
  type ProviderId,
  type ProviderInfo,
} from "@mythra/protocol";
import {
  type DetectContext,
  type DetectResult,
  isProviderError,
  type OpenHiddenTerminal,
  type OpenOptions,
  type ProcessLauncher,
  type ProviderAdapter,
  ProviderError,
  toProtocolCapabilities,
} from "@mythra/provider-kit";
import type {
  OpenedSession,
  OpenSessionRequest,
  ProviderAccountsPort,
  ProviderPort,
  ProviderProgramsPort,
  ProviderSignInsPort,
} from "./ports.ts";
import { ProviderAccounts } from "./provider-accounts.ts";
import { ProviderModels } from "./provider-models.ts";
import { ProviderPrograms } from "./provider-programs.ts";
import { ProviderSignIns } from "./provider-sign-ins.ts";

export interface AdapterProviderOptions {
  adapters: Partial<Record<ProviderId, ProviderAdapter>>;
  launcher: ProcessLauncher;
  /** For a provider that says something only on its screen. Absent: it goes without. */
  terminal?: OpenHiddenTerminal;
  /** The provider child environment, already scrubbed (`buildProviderEnv`). */
  env: Record<string, string>;
  minVersion?: Partial<Record<ProviderId, string>>;
  /** Where extra accounts' folders go, `<root>/<provider>/<id>` (M3.38). Absent: no extra ones. */
  accountsRoot?: string;
}

export interface AdapterProviderPort extends ProviderPort {
  /** Re-runs passive detection (startup and `providers.refresh`). */
  refresh(provider?: ProviderId): Promise<void>;
  setBilling(choices: Partial<Record<ProviderId, BillingChoice>>): void;
  accounts: ProviderAccountsPort;
  programs: ProviderProgramsPort;
  signIns: ProviderSignInsPort;
}

const SIGNED_OUT: DetectResult = { status: "signedOut" };

export function createAdapterProviderPort(o: AdapterProviderOptions): AdapterProviderPort {
  const infos = new Map<ProviderId, ProviderInfo>();
  // The user's choice per provider (settings); a provider without one bills its sign-in.
  let billing: Partial<Record<ProviderId, BillingChoice>> = {};
  const registry = new ProviderAccounts(o.accountsRoot ?? null);
  /** Each extra account's last detection. Main's is the provider's own (`infos`). */
  const detected = new Map<ProviderId, Map<string, DetectResult>>();
  const support = (provider: ProviderId) => o.adapters[provider]?.accounts;
  /** The environment with the account's folder variable set; main's is left as it was. */
  const withHome = <E extends Record<string, string | undefined>>(
    provider: ProviderId,
    account: string,
    env: E,
  ): E => {
    const s = support(provider);
    if (!s || account === MAIN_ACCOUNT) return env;
    const home = registry.home(provider, s, account);
    if (!home) throw new ProviderError("signedOut", "That account was removed.");
    return { ...env, [s.homeEnv]: home };
  };
  const ctx = (provider: ProviderId, account = MAIN_ACCOUNT): DetectContext => ({
    env: withHome(provider, account, process.env),
    platform: process.platform,
    homeDir: homedir(),
    launcher: o.launcher,
    ...(o.terminal ? { terminal: o.terminal } : {}),
    ...(billing[provider] ? { billing: billing[provider] } : {}),
  });
  const entries = () =>
    Object.entries(o.adapters).filter((e): e is [ProviderId, ProviderAdapter] => !!e[1]);
  const programs = new ProviderPrograms(entries, (id) => ctx(id));
  const lists = new ProviderModels();
  // The first full detection; later refreshes keep the last result visible while they run.
  let first: Promise<void> | null = null;

  /** `ProviderInfo.accounts`, from the last detections and what Settings calls them. */
  function accountsOf(provider: ProviderId, main: ProviderInfo): ProviderAccount[] | undefined {
    if (!support(provider) || !o.accountsRoot) return undefined;
    const mine = detected.get(provider);
    const own: DetectResult = mine?.get(MAIN_ACCOUNT) ?? { status: main.status, auth: main.auth };
    return [
      registry.entry(provider, MAIN_ACCOUNT, own),
      ...registry
        .records(provider)
        .map((a) => registry.entry(provider, a.id, mine?.get(a.id) ?? SIGNED_OUT)),
    ];
  }

  function republish(provider: ProviderId): void {
    const info = infos.get(provider);
    if (!info) return;
    const accounts = accountsOf(provider, info);
    const { accounts: _old, signIns: _runs, ...rest } = info;
    infos.set(provider, {
      ...rest,
      ...(accounts ? { accounts } : {}),
      ...signIns.runsOf(provider),
    });
  }

  const signIns = new ProviderSignIns({
    adapter: (provider) => o.adapters[provider],
    has: (provider, account) => registry.has(provider, account),
    context: ctx,
    folder: prepareFolder,
    free: (provider) => programs.free(provider),
    async detect(provider, account) {
      if (account === MAIN_ACCOUNT) return detect(provider);
      await detectAccount(provider, account);
      republish(provider);
    },
    detected: (provider, account) => detected.get(provider)?.get(account) ?? null,
    changed: republish,
  });

  /** Brings an extra account's shared settings up to date, and names its folder. Null for main. */
  function prepareFolder(provider: ProviderId, account: string): string | null {
    const s = support(provider);
    const home = s && account !== MAIN_ACCOUNT ? registry.home(provider, s, account) : null;
    if (s && home) s.prepare(home, s.mainHome(process.env, homedir()));
    return home;
  }

  async function detectAccount(provider: ProviderId, account: string): Promise<void> {
    const adapter = o.adapters[provider];
    if (!adapter || !support(provider) || !registry.has(provider, account)) return;
    await programs.free(provider);
    let d: DetectResult;
    try {
      prepareFolder(provider, account);
      d = await adapter.detect(ctx(provider, account));
    } catch (err) {
      d = { status: "error", error: err instanceof Error ? err.message : String(err) };
    }
    const mine = detected.get(provider) ?? new Map<string, DetectResult>();
    mine.set(account, d);
    detected.set(provider, mine);
  }

  async function detect(only?: ProviderId): Promise<void> {
    for (const [id, adapter] of entries()) {
      if (!only || only === id) await lists.detection(id, () => detectOne(id, adapter));
    }
  }

  async function detectOne(id: ProviderId, adapter: ProviderAdapter): Promise<void> {
    await programs.free(id);
    await lists.idle(id, billing[id]);
    const on = ctx(id);
    let d: DetectResult;
    let models: Awaited<ReturnType<ProviderAdapter["models"]>> = [];
    try {
      d = await adapter.detect(on);
      if (d.status === "ready") models = await adapter.models(on);
    } catch (err) {
      // One provider that can't be read says so, and the others are still looked at.
      d = { status: "error", error: err instanceof Error ? err.message : String(err) };
    }
    lists.keep(id, on.billing, d.status === "ready" ? models : null);
    const auth = d.auth ?? { billing: "unknown" as const, label: "Unknown", fingerprint: "" };
    const model = models.find((m) => m.default)?.id ?? models[0]?.id ?? "";
    const mine = detected.get(id) ?? new Map<string, DetectResult>();
    mine.set(MAIN_ACCOUNT, d);
    detected.set(id, mine);
    if (support(id)) for (const a of registry.records(id)) await detectAccount(id, a.id);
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
        ...(adapter.signIn ? { signIn: true } : {}),
      },
      ...(d.error === undefined ? {} : { error: d.error }),
      ...(d.apiKey === undefined ? {} : { apiKey: d.apiKey }),
      ...(d.billingOptions === undefined ? {} : { billingOptions: d.billingOptions }),
    });
    republish(id);
  }

  async function openOn(adapter: ProviderAdapter, opts: OpenOptions, resume?: string) {
    if (resume) {
      try {
        return await adapter.resume(resume, opts);
      } catch (err) {
        // The provider lost the session: start a new one. Native history is only for resume.
        if (!isProviderError(err, "resumeFailed")) throw err;
      }
    }
    return null;
  }

  /** `ended` is called once the session is gone, closed or not. */
  async function openSession(
    adapter: ProviderAdapter,
    req: OpenSessionRequest,
    ended: () => void,
  ): Promise<OpenedSession> {
    const account = req.account ?? MAIN_ACCOUNT;
    const bills = req.billing ?? billing[req.provider];
    const s = support(req.provider);
    const home = s ? registry.home(req.provider, s, account) : null;
    prepareFolder(req.provider, account);
    const opts: OpenOptions = {
      ...(bills ? { billing: bills } : {}),
      cwd: req.cwd,
      model: req.model,
      effort: req.effort,
      permissionMode: req.permissionMode,
      env: withHome(req.provider, account, o.env),
      launcher: o.launcher,
      onSessionEvent: (e) => {
        if (e.type === "exited") ended();
        req.onSessionEvent(e);
      },
      ...(req.mcpServers?.length ? { mcpServers: req.mcpServers } : {}),
      ...(req.instructions?.length ? { instructions: req.instructions } : {}),
      ...(req.skillRoots?.length ? { skillRoots: req.skillRoots } : {}),
      ...(req.ephemeral ? { ephemeral: true } : {}),
      ...(req.readsOnly ? { readsOnly: true } : {}),
    };
    const told = (briefing: string): OpenOptions => ({
      ...opts,
      instructions: [...(opts.instructions ?? []), briefing],
    });
    const again: OpenOptions = {
      ...(req.briefing ? told(req.briefing) : opts),
      ...(req.sessionGrants?.length ? { sessionGrants: req.sessionGrants } : {}),
    };
    let opened: OpenedSession | null = null;
    const carry = req.carry;
    if (carry && s && home) {
      // The conversation moves with the thread: its transcript when the provider can carry
      // one, else (or when that resume fails) a session that starts from the briefing.
      const from =
        registry.home(req.provider, s, carry.from) ?? registry.folder(req.provider, carry.from);
      const copied =
        !!req.resumeSessionId && !!from && !!s.carry?.(req.resumeSessionId, from, home);
      const session = copied ? await openOn(adapter, again, req.resumeSessionId) : null;
      if (session) opened = { session, carried: "transcript" };
      else opened = { session: await adapter.open(told(carry.briefing)), carried: "briefing" };
    } else {
      const session = await openOn(adapter, again, req.resumeSessionId);
      opened = session ? { session, resumed: true } : { session: await adapter.open(opts) };
    }
    const untrack = registry.track(req.provider, account, opened.session);
    const close = opened.session.close.bind(opened.session);
    opened.session.close = () => {
      untrack();
      ended();
      return close();
    };
    return opened;
  }

  const accounts: ProviderAccountsPort = {
    set(lists) {
      registry.set(lists);
      for (const id of infos.keys()) republish(id);
    },
    supports: (provider) => !!support(provider) && !!o.accountsRoot,
    prepare(provider, id) {
      const s = support(provider);
      const home = s ? registry.folder(provider, id) : null;
      if (s && home) s.prepare(home, s.mainHome(process.env, homedir()));
    },
    remove: (provider, id) => registry.remove(provider, id, support(provider)),
    async sweep() {
      for (const [id] of entries()) {
        for (const orphan of registry.orphans(id)) {
          await registry.remove(id, orphan, support(id)).catch(() => {});
        }
      }
    },
    async refresh(provider, id) {
      const list = id ? [id] : registry.records(provider).map((a) => a.id);
      for (const a of list) await detectAccount(provider, a);
      republish(provider);
    },
    canCarry: (provider) => !!support(provider)?.carry,
    defaultOf: (provider) => registry.defaultOf(provider),
    nameOf: (provider, id) => registry.nameOf(provider, id),
  };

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

    accounts,
    programs,
    signIns,

    async open(req): Promise<OpenedSession> {
      const adapter = o.adapters[req.provider];
      if (!adapter) throw new Error(`no adapter for ${req.provider}`);
      const opening = await programs.opening(req.provider);
      try {
        return await openSession(adapter, req, opening);
      } catch (err) {
        opening();
        throw err;
      }
    },

    limitProviders: () => entries().flatMap(([id, a]) => (a.limits ? [id] : [])),

    limitsMinReadMs: (provider) => o.adapters[provider]?.limits?.minReadMs,

    async readLimits(provider, account = MAIN_ACCOUNT) {
      const source = o.adapters[provider]?.limits;
      await programs.free(provider);
      return source ? source.read(ctx(provider, account)) : null;
    },

    creditProviders: () => entries().flatMap(([id, a]) => (a.credits ? [id] : [])),

    async readCredits(provider) {
      const source = o.adapters[provider]?.credits;
      return source ? source.read(ctx(provider)) : null;
    },

    onLimits(listener) {
      const offs = entries().flatMap(([id, a]) =>
        a.limits ? [a.limits.subscribe((r) => listener(id, r, registry.ofHome(id, r.home)))] : [],
      );
      return () => {
        for (const off of offs) off();
      };
    },

    async models(provider): Promise<ModelInfo[]> {
      const adapter = o.adapters[provider];
      if (!adapter) return [];
      await programs.free(provider);
      const models = await lists.read(
        provider,
        () => billing[provider],
        () => adapter.models(ctx(provider)),
      );
      return models.map((m) => ({ ...m, provider }));
    },
  };
}
