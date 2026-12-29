// The Claude adapter (M3.1–M3.3): detection, the model catalog, and sessions over the official
// Agent SDK, run through Mythra's launcher and the user's own `claude` install (decisions/0001).
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import type { AuthSource } from "@mythra/protocol";
import {
  type AdapterCapabilities,
  type DetectContext,
  type DetectResult,
  LimitsEmitter,
  type LimitsReport,
  type OpenOptions,
  type ProviderAdapter,
  ProviderError,
  type ProviderModel,
  type ProviderSession,
} from "@mythra/provider-kit";
import { accountEmail, claudeAccounts } from "./accounts.ts";
import {
  billingOptions,
  type ClaudeKeyOptions,
  keyFingerprint,
  keyInfo,
  keyRefusal,
  NO_KEY,
  requireKey,
  scrubKey,
} from "./api-key.ts";
import { type ClaudeBilling, checkBilling } from "./billing.ts";
import { type ResolvedBinary, resolveClaudeBinary } from "./binary.ts";
import { buildClaudeEnv, withClaudeEnv } from "./env.ts";
import { usageReport } from "./limits.ts";
import { isReleasedId, toProviderModels } from "./models.ts";
import { buildSessionOptions } from "./options.ts";
import { autoDecision, CLAUDE_PERMISSION_MODES, takeMode } from "./permissions.ts";
import { probeClaude } from "./probe.ts";
import { ClaudeSession } from "./session.ts";
import { restoreGrants } from "./session-grants.ts";
import { claudeSignIn } from "./sign-in.ts";
import { claudeUpdates } from "./updates.ts";
import { isSupportedVersion, MIN_CLAUDE_VERSION, outdatedCliMessage } from "./version.ts";

/**
 * Who pays comes with each detection (`DetectContext.billing`) and each open (`OpenOptions.billing`):
 * the user's sign-in unless they chose API-key billing (decisions/0011). The key options read the
 * key Mythra saved for that.
 */
export interface ClaudeAdapterOptions extends ClaudeKeyOptions {
  /** Path override from settings; otherwise the binary is found (CLAUDE-055). */
  executablePath?: string | null;
  /** D1's Isolated switch: no user, project or local Claude settings. */
  isolated?: () => boolean;
  /** In-process SDK MCP servers (Mythra's `/mcp` tools), attached to every session. */
  inProcessMcp?: () => Record<string, McpSdkServerConfigWithInstance>;
  /** Bound on the initialize answer at open. Default 30 s. */
  openTimeoutMs?: number;
  /** How long close() lets the CLI save its transcript and exit. Default 5 s (CLAUDE-015). */
  closeGraceMs?: number;
  platform?: NodeJS.Platform;
}

const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export function claudeCapabilities(): AdapterCapabilities {
  return {
    // Steers go in at `next` priority, read between the parent's steps.
    // quirk: CLAUDE-011
    steer: { supported: true, midTurnSafe: true },
    interrupt: true,
    resume: true,
    approvals: true,
    questions: true,
    // Base64 image blocks in the user message. quirk: CLAUDE-064
    images: true,
    permissionModes: CLAUDE_PERMISSION_MODES,
    efforts: CLAUDE_EFFORTS,
    nativeSubagents: false,
    mcp: { supported: true, injection: "sessionOption" },
    skills: "native",
    instructions: { injection: "systemPromptAppend" },
  };
}

export function createClaudeAdapter(options: ClaudeAdapterOptions): ProviderAdapter {
  const platform = options.platform ?? process.platform;
  let binary: ResolvedBinary | null = null;
  let catalog: { at: number; models: ProviderModel[] } | null = null;
  const limits = new LimitsEmitter();

  const findBinary = async (ctx: DetectContext): Promise<ResolvedBinary | null> => {
    // The version check needs no credential, so it never gets the key.
    const childEnv = buildClaudeEnv({
      parent: ctx.env,
      homeDir: ctx.homeDir,
      billing: "subscription",
      platform,
    });
    binary = await resolveClaudeBinary({
      env: ctx.env,
      platform,
      homeDir: ctx.homeDir,
      launcher: ctx.launcher,
      override: options.executablePath ?? null,
      childEnv,
      ...(ctx.startMs === undefined ? {} : { timeoutMs: ctx.startMs }),
    });
    return binary;
  };

  const detect = async (ctx: DetectContext): Promise<DetectResult> => {
    const bin = await findBinary(ctx);
    if (!bin) return { status: "notInstalled", error: "Claude Code wasn't found." };
    const base = { version: bin.version, binaryPath: bin.path };
    if (!isSupportedVersion(bin.version)) {
      return {
        ...base,
        status: "tooOld",
        error: `Claude Code ${MIN_CLAUDE_VERSION} or later is needed.`,
      };
    }
    const billing = ctx.billing ?? "subscription";
    const saved = await savedKey();
    // Only an engine that keeps the key offers the choice.
    const offer = options.apiKey
      ? { billingOptions: billingOptions(billing), apiKey: keyInfo(saved.key !== null) }
      : {};
    if (saved.error) return { ...base, ...offer, status: "error", error: saved.error };
    const key = billing === "apiKey" ? saved.key : null;
    if (billing === "apiKey") {
      // No key isn't a fault: the user chose API-key billing and has to give Mythra the key.
      if (!key) return { ...base, ...offer, status: "needsSetup", auth: NO_KEY };
      const refused = await keyRefusal(options, key);
      if (refused) {
        const auth = { ...NO_KEY, fingerprint: keyFingerprint(key) };
        return {
          ...base,
          ...offer,
          apiKey: keyInfo(true, true),
          status: "error",
          auth,
          error: refused,
        };
      }
    }
    try {
      const p = await probe(ctx, bin, billing, key);
      // The running process's version wins over the file's.
      // quirk: CLAUDE-052
      const version = p.version ?? bin.version;
      catalog = { at: Date.now(), models: toProviderModels(p.models, version) };
      const check = checkBilling(p.account, billing);
      if (!check.ok) {
        const status = check.refusal === "noCredential" ? "signedOut" : "billingAmbiguous";
        return { ...base, ...offer, version, status, error: check.message };
      }
      const email = accountEmail(p.account);
      return {
        ...base,
        ...offer,
        version,
        status: "ready",
        auth: billed(check.auth, key),
        ...(email ? { email } : {}),
      };
    } catch (err) {
      const error = scrubKey(err instanceof Error ? err.message : String(err), key ?? undefined);
      return { ...base, ...offer, status: "error", error };
    }
  };

  /** Whether a key is saved, for every detection: Settings shows it beside the choice. */
  const savedKey = async (): Promise<{ key: string | null; error?: string }> => {
    try {
      return { key: (await options.apiKey?.()) ?? null };
    } catch (err) {
      return { key: null, error: err instanceof Error ? err.message : String(err) };
    }
  };

  const probe = (
    ctx: DetectContext,
    bin: ResolvedBinary,
    billing: ClaudeBilling,
    key: string | null,
    usage = false,
  ) =>
    probeClaude({
      executablePath: bin.path,
      launcher: ctx.launcher,
      env: buildClaudeEnv({
        parent: ctx.env,
        homeDir: ctx.homeDir,
        binaryDir: dirname(bin.path),
        billing,
        platform,
        ...(key ? { apiKey: key } : {}),
      }),
      cwd: ctx.homeDir,
      platform,
      usage,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

  /** Plan limits apply to a subscription login only; the read starts no model request. */
  const readLimits = async (ctx: DetectContext): Promise<LimitsReport | null> => {
    if ((ctx.billing ?? "subscription") !== "subscription") return null;
    const bin = binary ?? (await findBinary(ctx));
    if (!bin || !isSupportedVersion(bin.version)) return null;
    const billing = "subscription";
    const p = await probe(ctx, bin, billing, null, true);
    const check = checkBilling(p.account, billing);
    // An account the probe couldn't read is a failed read, not "no limits": the engine keeps the
    // last ones it knew (M3.37) instead of clearing them.
    if (!check.ok && check.refusal === "unreported")
      throw new Error("Claude's account didn't load.");
    if (!check.ok || check.auth.billing !== "subscription") return null;
    if (p.usage === null || p.usage === undefined) throw new Error("Claude's usage read failed.");
    return usageReport(p.usage);
  };

  const start = async (resumeId: string | null, o: OpenOptions): Promise<ProviderSession> => {
    const executablePath = options.executablePath ?? binary?.path;
    if (!executablePath) throw new ProviderError("notInstalled", "Claude Code wasn't found.");
    const { query } = await import("./sdk.ts");
    // Exactly the billing this session was opened for; without its key nothing starts.
    const billing = o.billing ?? "subscription";
    const key = billing === "apiKey" ? await requireKey(options) : undefined;
    // A key's process runs scrubbed and starts in the default mode whatever was asked: until
    // Claude Code takes the session's mode (below), Edit files is emulated here (CLAUDE-077).
    let emulated = key !== undefined;
    const session = new ClaudeSession({
      launcher: o.launcher,
      auto: (tool, input) =>
        autoDecision(o.permissionMode, tool, emulated ? { cwd: o.cwd, input } : undefined),
      grants: o.sessionGrants,
      recorder: o.recorder ?? null,
      onSessionEvent: o.onSessionEvent,
      // Plan limits belong to the sign-in; a key has none. The folder says which sign-in (M3.38).
      ...(key ? {} : { onLimits: (r: LimitsReport) => limits.emit({ ...r, ...homeOf(o.env) }) }),
      closeGraceMs: options.closeGraceMs ?? 5_000,
    });
    // A fresh session gets an id we choose: `system/init` only comes after the first prompt.
    // quirk: CLAUDE-041
    const sessionId = resumeId ?? randomUUID();
    const sdkOptions = buildSessionOptions({
      open: {
        ...o,
        env: withClaudeEnv(o.env, {
          billing,
          platform,
          ...(key ? { apiKey: key } : {}),
          exactModel: isReleasedId(o.model),
        }),
      },
      executablePath,
      isolated: options.isolated?.() ?? false,
      sessionId,
      resume: resumeId !== null,
      ...(options.inProcessMcp ? { inProcessMcp: options.inProcessMcp() } : {}),
      canUseTool: session.canUseTool,
      onElicitation: session.onElicitation,
      onUserDialog: session.onUserDialog,
      spawn: session.spawn,
      stderr: () => {},
      platform,
    });
    session.attach(query({ prompt: session.input, options: sdkOptions }));
    const fail = async (code: ProviderError["code"], message: string): Promise<never> => {
      await session.close();
      throw new ProviderError(code, scrubKey(message, key));
    };
    // biome-ignore lint/style/noNonNullAssertion: attach() just set it.
    const q = session.query!;
    const startFailed = (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      if (/No conversation found/i.test(message)) return fail("resumeFailed", message);
      if (message === TIMEOUT)
        return fail("startTimeout", "Claude Code didn't finish starting in time.");
      // quirk: CLAUDE-061
      const outdated = outdatedCliMessage(session.stderrTail());
      return fail("closed", outdated ?? `Claude Code didn't start: ${message}`);
    };
    const openTimeoutMs = options.openTimeoutMs ?? 30_000;
    let init: Awaited<ReturnType<typeof q.initializationResult>>;
    try {
      init = await withTimeout(q.initializationResult(), openTimeoutMs, o.signal);
    } catch (err) {
      return startFailed(err);
    }
    session.recordInit(init);
    // Billing comes from the running process, before any user content.
    // quirk: CLAUDE-002
    const check = checkBilling((init as { account?: unknown }).account, billing);
    if (!check.ok) {
      return fail(
        check.refusal === "noCredential" ? "signedOut" : "billingAmbiguous",
        check.message,
      );
    }
    const raw = init as unknown as { claude_code_version?: unknown };
    const version = typeof raw.claude_code_version === "string" ? raw.claude_code_version : null;
    // The gate reads the running process, not the file on disk.
    // quirk: CLAUDE-052, CLAUDE-053
    if (!isSupportedVersion(version)) {
      return fail(
        "unsupported",
        `Claude Code ${MIN_CLAUDE_VERSION} or later is needed (running ${version ?? "unknown"}).`,
      );
    }
    // The scrub keeps the key from the agent's commands; the mode is asked for again so that it
    // means what it means on a sign-in. Nothing has been sent yet, so no call ran in another mode.
    // quirk: CLAUDE-077
    if (key) {
      try {
        emulated = !(await withTimeout(takeMode(q, o.permissionMode), openTimeoutMs, o.signal));
      } catch (err) {
        return startFailed(err);
      }
    }
    // What the user allowed for this session, before anything runs in it. quirk: CLAUDE-093
    if (o.sessionGrants?.length) {
      try {
        await withTimeout(restoreGrants(q, o.sessionGrants), openTimeoutMs, o.signal);
      } catch (err) {
        return startFailed(err);
      }
    }
    session.init = {
      sessionId,
      model: o.model,
      version: version as string,
      auth: billed(check.auth, key ?? null),
      capabilities: claudeCapabilities(),
    };
    return session;
  };

  return {
    id: "claude",
    displayName: "Claude Code",
    logo: "claude",
    detect,
    models: async (ctx) => {
      if (!catalog || Date.now() - catalog.at > 60_000) await detect(ctx);
      return catalog?.models ?? [];
    },
    capabilities: (_model: string, _account: AuthSource) => claudeCapabilities(),
    open: (o) => start(null, o),
    resume: (id, o) => start(id, o),
    limits: { read: readLimits, subscribe: (l) => limits.subscribe(l) },
    accounts: claudeAccounts,
    signIn: claudeSignIn(findBinary, platform),
    updates: claudeUpdates(findBinary, platform),
  };
}

/** The sign-in's own folder, when the session runs from one (an extra account, M3.38). */
function homeOf(env: Readonly<Record<string, string>>): { home?: string } {
  const home = env.CLAUDE_CONFIG_DIR;
  return home ? { home } : {};
}

/** A key's sessions are bound to that key: replacing it opens new ones (the runner's session key). */
function billed(auth: AuthSource, key: string | null): AuthSource {
  return auth.billing === "apiKey" && key ? { ...auth, fingerprint: keyFingerprint(key) } : auth;
}

const TIMEOUT = "mythra:timeout";

async function withTimeout<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(TIMEOUT)), ms);
        signal?.addEventListener("abort", () => reject(new Error("cancelled")));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
