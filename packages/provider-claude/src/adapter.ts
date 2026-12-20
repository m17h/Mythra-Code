// The Claude adapter (M3.1–M3.3): detection, the model catalog, and sessions over the official
// Agent SDK, run through Mythra's launcher and the user's own `claude` install (decisions/0001).
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { type McpSdkServerConfigWithInstance, query } from "@anthropic-ai/claude-agent-sdk";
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
import { type ClaudeBilling, checkBilling } from "./billing.ts";
import { type ResolvedBinary, resolveClaudeBinary } from "./binary.ts";
import { buildClaudeEnv, withClaudeEnv } from "./env.ts";
import { usageReport } from "./limits.ts";
import { buildSessionOptions } from "./options.ts";
import { CLAUDE_PERMISSION_MODES } from "./permissions.ts";
import { probeClaude, toProviderModels } from "./probe.ts";
import { ClaudeSession } from "./session.ts";
import { isSupportedVersion, MIN_CLAUDE_VERSION, outdatedCliMessage } from "./version.ts";

export interface ClaudeAdapterOptions {
  /** The billing method the user chose for Claude; read at each detect and open. */
  billing: () => ClaudeBilling;
  /** The API key from the OS credential store, under API-key billing only. */
  apiKey?: () => string | undefined;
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

export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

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
    nativeSubagents: true,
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
    const childEnv = buildClaudeEnv({
      parent: ctx.env,
      homeDir: ctx.homeDir,
      billing: options.billing(),
      platform,
    });
    binary = await resolveClaudeBinary({
      env: ctx.env,
      platform,
      homeDir: ctx.homeDir,
      launcher: ctx.launcher,
      override: options.executablePath ?? null,
      childEnv,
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
    const billing = options.billing();
    try {
      const p = await probe(ctx, bin, billing);
      catalog = { at: Date.now(), models: toProviderModels(p.models) };
      // The running process's version wins over the file's.
      // quirk: CLAUDE-052
      const version = p.version ?? bin.version;
      const check = checkBilling(p.account, billing);
      if (!check.ok) {
        const status = check.refusal === "noCredential" ? "signedOut" : "billingAmbiguous";
        return { ...base, version, status, error: check.message };
      }
      return { ...base, version, status: "ready", auth: check.auth };
    } catch (err) {
      return { ...base, status: "error", error: err instanceof Error ? err.message : String(err) };
    }
  };

  const probe = (ctx: DetectContext, bin: ResolvedBinary, billing: ClaudeBilling, usage = false) =>
    probeClaude({
      executablePath: bin.path,
      launcher: ctx.launcher,
      env: buildClaudeEnv({
        parent: ctx.env,
        homeDir: ctx.homeDir,
        binaryDir: dirname(bin.path),
        billing,
        platform,
        ...apiKey(billing),
      }),
      cwd: ctx.homeDir,
      platform,
      usage,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });

  /** Plan limits apply to a subscription login only; the read starts no model request. */
  const readLimits = async (ctx: DetectContext): Promise<LimitsReport | null> => {
    const billing = options.billing();
    if (billing !== "subscription") return null;
    const bin = binary ?? (await findBinary(ctx));
    if (!bin || !isSupportedVersion(bin.version)) return null;
    const p = await probe(ctx, bin, billing, true);
    const check = checkBilling(p.account, billing);
    if (!check.ok || check.auth.billing !== "subscription") return null;
    if (p.usage === null || p.usage === undefined) throw new Error("Claude's usage read failed.");
    return usageReport(p.usage);
  };

  const apiKey = (billing: ClaudeBilling): { apiKey?: string } => {
    const key = billing === "apiKey" ? options.apiKey?.() : undefined;
    return key ? { apiKey: key } : {};
  };

  const start = async (resumeId: string | null, o: OpenOptions): Promise<ProviderSession> => {
    const executablePath = options.executablePath ?? binary?.path;
    if (!executablePath) throw new ProviderError("notInstalled", "Claude Code wasn't found.");
    const billing = options.billing();
    const session = new ClaudeSession({
      launcher: o.launcher,
      modeId: o.permissionMode,
      recorder: o.recorder ?? null,
      onSessionEvent: o.onSessionEvent,
      onLimits: (r) => limits.emit(r),
      closeGraceMs: options.closeGraceMs ?? 5_000,
    });
    // A fresh session gets an id we choose: `system/init` only comes after the first prompt.
    // quirk: CLAUDE-041
    const sessionId = resumeId ?? randomUUID();
    const sdkOptions = buildSessionOptions({
      open: { ...o, env: withClaudeEnv(o.env, { billing, platform, ...apiKey(billing) }) },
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
      throw new ProviderError(code, message);
    };
    let init: Awaited<ReturnType<NonNullable<ClaudeSession["query"]>["initializationResult"]>>;
    try {
      init = await withTimeout(
        // biome-ignore lint/style/noNonNullAssertion: attach() just set it.
        session.query!.initializationResult(),
        options.openTimeoutMs ?? 30_000,
        o.signal,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const stderr = session.stderrTail();
      if (/No conversation found/i.test(message)) return fail("resumeFailed", message);
      if (message === TIMEOUT)
        return fail("startTimeout", "Claude Code didn't finish starting in time.");
      // quirk: CLAUDE-061
      return fail("closed", outdatedCliMessage(stderr) ?? `Claude Code didn't start: ${message}`);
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
    session.init = {
      sessionId,
      model: o.model,
      version: version as string,
      auth: check.auth,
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
  };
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
