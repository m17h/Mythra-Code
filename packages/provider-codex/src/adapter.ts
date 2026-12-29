// The Codex adapter: `codex app-server` over stdio (PLAN §2 "Provider layer").
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import type { AuthSource } from "@mythra/protocol";
import {
  type AdapterCapabilities,
  type DetectContext,
  type DetectResult,
  type OpenOptions,
  type ProcessLauncher,
  type ProviderAdapter,
  ProviderError,
  type ProviderModel,
  type ProviderSession,
} from "@mythra/provider-kit";
import {
  accountFromRead,
  billingRefusal,
  type CodexBilling,
  type CodexMode,
  limitsReport,
  parseRateLimits,
  type RateLimits,
  threadAuth,
} from "./account.ts";
import { codexAccounts } from "./accounts.ts";
import { offeredEfforts, PERMISSION_MODES, sandboxPolicy, threadParams } from "./config.ts";
import { fileIdentity, findCodex, versionLess } from "./discovery.ts";
import { codexChildEnv, effectiveHome, prepareIsolatedHome } from "./home.ts";
import { type CodexRoute, checkRoutedProvider, nativeProvider } from "./route.ts";
import type { CodexRuntime, RuntimeProfile } from "./runtime.ts";
import { defaultServerFolder, prepareServerFolder } from "./sandbox.ts";
import { CodexSession } from "./session.ts";
import { codexSignIn } from "./sign-in.ts";
import { startThread } from "./start.ts";
import { CodexSupervisor, type Lease, type SupervisorOptions } from "./supervisor.ts";
import { codexUpdates } from "./updates.ts";
import { isObject, type JsonObject, str } from "./wire.ts";

export const MIN_CODEX_VERSION = "0.177.0";
const MAX_MODEL_PAGES = 20;

export interface CodexAdapterOptions {
  /** Shared (default): the user's own CODEX_HOME. Isolated: a private home under Mythra's data dir. */
  mode?: CodexMode;
  /** Isolated only; shared mode always bills the ChatGPT subscription. */
  billing?: CodexBilling;
  isolatedHome?: string;
  apiKey?: string;
  /** A known executable, skipping discovery (also how tests point at a fake server). */
  command?: { path: string; args?: readonly string[] };
  /**
   * The empty folder `codex app-server` starts in (the engine passes one beside its state folder).
   * Default: `mythra-codex-server` in the OS temp folder. Never the profile. quirk: CODEX-057
   */
  serverFolder?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  clientVersion?: string;
  supervisor?: CodexSupervisor;
  supervisorOptions?: SupervisorOptions;
  /** Another model provider for every thread, and who pays for it (OpenRouter). Shared mode only. */
  route?: CodexRoute;
  /**
   * Model providers of Mythra's own whose threads a resume moves onto Codex's built-in `openai`:
   * a thread the user ran on their API key, continued on their ChatGPT sign-in. quirk: CODEX-064
   */
  adopt?: readonly string[];
  /** How long a turn Codex says failed may take to complete before it's ended. Default 5 s. */
  failGraceMs?: number;
}

export interface CodexAdapter extends ProviderAdapter {
  readonly supervisor: CodexSupervisor;
  /** Finds the executable and its version, starting nothing else. */
  locate(ctx: DetectContext): Promise<{ path: string; version: string | null }>;
  /** Quota windows; null under API-key billing, which has none. */
  rateLimits(ctx: DetectContext): Promise<RateLimits | null>;
  /** The runtime profile key for an environment, for supervisor status and restarts. */
  profileKey(env: Record<string, string>, launcher: ProcessLauncher): Promise<string>;
  dispose(): Promise<void>;
}

/** `images`: false for a model whose `inputModalities` leave out "image" (quirk: CODEX-053). */
export function codexCapabilities(o: { images?: boolean } = {}): AdapterCapabilities {
  return {
    steer: { supported: true, midTurnSafe: true },
    interrupt: true,
    resume: true,
    approvals: true,
    questions: true,
    images: o.images ?? true,
    permissionModes: PERMISSION_MODES,
    efforts: null,
    // Pinned off on every thread. quirk: CODEX-006
    nativeSubagents: false,
    mcp: { supported: true, injection: "threadConfig" },
    skills: "native",
    instructions: { injection: "developerInstructions", maxBlockBytes: 4000 },
  };
}

export function createCodexAdapter(options: CodexAdapterOptions = {}): CodexAdapter {
  const mode = options.mode ?? "shared";
  const billing: CodexBilling =
    mode === "shared" ? "subscription" : (options.billing ?? "subscription");
  const homeDir = options.homeDir ?? homedir();
  const route = options.route;
  if (route && mode !== "shared")
    throw new ProviderError("unsupported", "a route needs shared mode");
  const platform = options.platform ?? process.platform;
  const supervisor = options.supervisor ?? new CodexSupervisor(options.supervisorOptions);
  // Models `model/list` says take no image input; any other model is assumed to.
  // quirk: CODEX-053
  const textOnly = new Set<string>();
  const capsFor = (model: string) => codexCapabilities({ images: !textOnly.has(model) });
  /** `identity` is the file's when it was found; none for a command given by a test. */
  let found: {
    path: string;
    args: readonly string[];
    version: string | null;
    identity?: string;
  } | null = options.command
    ? { path: options.command.path, args: options.command.args ?? ["app-server"], version: null }
    : null;

  const command = async (
    env: Readonly<Record<string, string | undefined>>,
    launcher: ProcessLauncher,
  ) => {
    // An update, Mythra's or the user's own, puts another program at the same path: look again.
    // quirk: CODEX-029
    if (found && (!found.identity || fileIdentity(found.path) === found.identity)) return found;
    const r = await findCodex({ env, launcher, homeDir, platform });
    if (!r) throw new ProviderError("notInstalled", "Codex isn't installed.");
    if ("error" in r) throw new ProviderError("notInstalled", r.error);
    found = { path: r.path, args: ["app-server"], version: r.version, identity: r.identity };
    return found;
  };

  const profile = async (
    env: Record<string, string>,
    launcher: ProcessLauncher,
  ): Promise<RuntimeProfile> => {
    const cmd = await command(env, launcher);
    const childEnv = codexChildEnv(env, {
      mode,
      billing,
      homeDir,
      ...(options.isolatedHome === undefined ? {} : { isolatedHome: options.isolatedHome }),
      ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
    });
    if (route) Object.assign(childEnv, await route.env());
    const home = effectiveHome(childEnv, homeDir);
    if (mode === "isolated") prepareIsolatedHome(home, platform);
    // quirk: CODEX-057
    const cwd = prepareServerFolder(options.serverFolder ?? defaultServerFolder(), homeDir);
    const envHash = createHash("sha256")
      .update(JSON.stringify(Object.entries(childEnv).sort(([a], [b]) => a.localeCompare(b))))
      .digest("hex");
    return {
      // One process is shared only between profiles that would start it identically; after an
      // update, sessions still running keep the old one.
      key: JSON.stringify([
        cmd.path,
        cmd.identity ?? "",
        cmd.args,
        cwd,
        mode,
        billing,
        home,
        envHash,
      ]),
      command: cmd.path,
      args: cmd.args,
      cwd,
      env: childEnv,
      launcher,
      shared: mode === "shared",
      clientVersion: options.clientVersion ?? "2.0.0",
      home,
    };
  };

  const detectProfile = (ctx: DetectContext) => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(ctx.env)) if (v !== undefined) env[k] = v;
    return profile(env, ctx.launcher);
  };

  const binding = (o: OpenOptions) =>
    createHash("sha256")
      .update(JSON.stringify([threadParams(o, route?.thread(o)), o.readsOnly === true]))
      .digest("hex");

  // A thread whose writable roots fail the guard is refused before any process or request, so
  // `thread/start|resume` never names an unsafe folder either. quirk: CODEX-032
  const checkRoots = (o: OpenOptions) => void sandboxPolicy(o.permissionMode, o.cwd, homeDir);

  const checkedAccount = async (rt: CodexRuntime) => {
    if (route) return route.auth();
    // The account is read before the billed `thread/start|resume`. quirk: CODEX-003
    const account = await rt.readAccount();
    const refusal = billingRefusal(mode, billing, account);
    if (refusal) throw refusal;
    return account.auth as AuthSource;
  };

  const begin = async (
    lease: Lease,
    o: OpenOptions,
    method: "thread/start" | "thread/resume",
    resumeId: string | null,
  ): Promise<ProviderSession> => {
    const rt = lease.runtime;
    try {
      const account = await checkedAccount(rt);
      let provider: string | undefined;
      if (resumeId !== null) provider = await nativeProvider(rt, resumeId);
      const session = new CodexSession({
        lease,
        threadId: resumeId ?? "",
        options: o,
        mode,
        billing,
        accountFingerprint: account.fingerprint,
        homeDir,
        failGraceMs: options.failGraceMs ?? 5_000,
        ...(route ? { route } : {}),
      });
      const params: JsonObject = { ...threadParams(o, route?.thread(o)) };
      if (resumeId !== null) {
        Object.assign(params, { threadId: resumeId, excludeTurns: true });
        // The reply still names the provider, so a thread Codex didn't move bills nobody
        // (CODEX-024).
        if (provider && options.adopt?.includes(provider)) params.modelProvider = "openai";
      }
      // A one-off session (a title, the Find run command's turn) isn't written to
      // `~/.codex/sessions`: it never shows in the user's own Codex history, and it starts no
      // memory job that stopping Codex would cut off. quirk: CODEX-067
      else if (o.ephemeral) params.ephemeral = true;
      // Codex says what the thread has used so far right after the reply: listen from before it.
      // quirk: CODEX-078
      if (resumeId !== null) rt.attach(resumeId, session, binding(o));
      const { threadId, reply } = await startThread(rt, session, {
        method,
        params,
        options: o,
        account: !route,
      });
      if (route) checkRoutedProvider(route, str(reply.modelProvider));
      session.bind(threadId);
      rt.attach(threadId, session, binding(o));
      session.init = {
        sessionId: threadId,
        model: str(reply.model) ?? o.model,
        version: rt.version,
        // quirk: CODEX-024
        auth: route ? account : threadAuth(account, str(reply.modelProvider) ?? provider),
        capabilities: capsFor(str(reply.model) ?? o.model),
      };
      return session;
    } catch (err) {
      if (resumeId !== null) rt.detach(resumeId);
      lease.release();
      throw err;
    }
  };

  async function rateLimits(ctx: DetectContext): Promise<RateLimits | null> {
    const p = await detectProfile(ctx);
    const account = accountFromRead(
      await supervisor.read(p, "account/read", { refreshToken: false }),
    );
    // No quota under API-key billing. quirk: CODEX-028
    if (account.auth?.billing !== "subscription") return null;
    return parseRateLimits(await supervisor.read(p, "account/rateLimits/read", {}));
  }

  return {
    id: "codex",
    displayName: "Codex",
    logo: "codex",
    supervisor,
    accounts: { ...codexAccounts, release: (home) => supervisor.stopIdleHome(home) },
    // Its environment is the one threads get, so it lands in the home they run from, the private
    // one of Isolated mode too.
    signIn: codexSignIn(supervisor, detectProfile),

    updates: codexUpdates({ homeDir, platform, release: () => supervisor.stopIdle() }),

    async locate(ctx) {
      const c = await command(ctx.env, ctx.launcher);
      return { path: c.path, version: c.version };
    },

    async detect(ctx): Promise<DetectResult> {
      let p: RuntimeProfile;
      try {
        p = await detectProfile(ctx);
      } catch (err) {
        const e = err as ProviderError;
        return {
          status:
            e.code === "notInstalled" && !/didn't start/.test(e.message) ? "notInstalled" : "error",
          error: e.message,
        };
      }
      const version = found?.version ?? null;
      const base = { binaryPath: p.command, ...(version ? { version } : {}) };
      if (version && versionLess(version, MIN_CODEX_VERSION)) return { status: "tooOld", ...base };
      try {
        const account = accountFromRead(
          await supervisor.read(p, "account/read", { refreshToken: false }),
        );
        if (!account.auth) return { status: "signedOut", ...base };
        const refusal = billingRefusal(mode, billing, account);
        return {
          status: refusal ? "billingAmbiguous" : "ready",
          ...base,
          auth: account.auth,
          ...(refusal ? { error: refusal.message } : {}),
          ...(account.email ? { email: account.email } : {}),
        };
      } catch (err) {
        return {
          status: "error",
          ...base,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async models(ctx): Promise<ProviderModel[]> {
      const p = await detectProfile(ctx);
      const out: ProviderModel[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < MAX_MODEL_PAGES; page++) {
        const params: JsonObject = cursor === null ? {} : { cursor };
        const r: JsonObject = await supervisor.read<JsonObject>(p, "model/list", params);
        for (const m of Array.isArray(r.data) ? r.data.filter(isObject) : []) {
          if (m.hidden === true || typeof m.id !== "string") continue;
          const efforts = Array.isArray(m.supportedReasoningEfforts)
            ? m.supportedReasoningEfforts.flatMap((e) =>
                isObject(e) && typeof e.reasoningEffort === "string" ? [e.reasoningEffort] : [],
              )
            : [];
          if (Array.isArray(m.inputModalities) && !m.inputModalities.includes("image")) {
            textOnly.add(m.id);
          } else {
            textOnly.delete(m.id);
          }
          out.push({
            id: m.id,
            label: str(m.displayName) ?? m.id,
            efforts: offeredEfforts(efforts),
            ...(m.isDefault === true ? { default: true } : {}),
          });
        }
        cursor = str(r.nextCursor) ?? null;
        if (cursor === null) break;
      }
      return out;
    },

    capabilities: (model) => capsFor(model),

    async open(o) {
      checkRoots(o);
      const lease = await supervisor.acquire(await profile(o.env, o.launcher));
      return begin(lease, o, "thread/start", null);
    },

    async resume(sessionId, o) {
      checkRoots(o);
      const p = await profile(o.env, o.launcher);
      // A thread loaded in a running process keeps the config it was loaded with; other bindings
      // need a process of their own. quirk: CODEX-011
      const loaded = supervisor.runtimes(p.key).some((rt) => {
        const b = rt.loadedBinding(sessionId);
        return b !== undefined && b !== binding(o);
      });
      const lease = await supervisor.acquire(p, { fresh: loaded });
      return begin(lease, o, "thread/resume", sessionId);
    },

    rateLimits,

    limits: {
      async read(ctx) {
        const r = await rateLimits(ctx);
        return r ? limitsReport(r, "snapshot") : null;
      },
      subscribe: (listener) => supervisor.limits.subscribe(listener),
    },

    profileKey: async (env, launcher) => (await profile(env, launcher)).key,

    dispose: () => supervisor.dispose(),
  };
}
