// The passive probe: start Claude Code, read its initialize answer (account, models, version) and
// close it, without a model request, a session file, settings hooks or MCP servers.
// quirk: CLAUDE-063
import { type ModelInfo, query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ProcessLauncher, ProviderModel, ProviderProcess } from "@mythra/provider-kit";
import { managedMcpPresent } from "./options.ts";
import { bridgeSpawn } from "./spawn-bridge.ts";

/** Windows native startup and cloud-provider init can take over 20 s.
 * quirk: CLAUDE-063 */
export const PROBE_TIMEOUT_MS = 25_000;
/** The usage read has its own bound: an uncached DNS lookup on Windows can take 11 s.
 * quirk: CLAUDE-048 */
export const USAGE_TIMEOUT_MS = 15_000;

export interface ProbeInput {
  executablePath: string;
  launcher: ProcessLauncher;
  env: Record<string, string>;
  cwd: string;
  platform: NodeJS.Platform;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Also read the plan's limits (the structured `/usage` answer). No model request. */
  usage?: boolean;
}

export interface ProbeResult {
  account: unknown;
  models: ModelInfo[];
  version: string | null;
  /** The `/usage` answer when asked for; null when the read failed or timed out. */
  usage?: unknown;
}

/** A prompt that never yields: the CLI initializes and waits, so no turn ever starts. */
function idlePrompt(stop: AbortSignal): AsyncIterable<SDKUserMessage> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () =>
        new Promise<IteratorResult<SDKUserMessage>>((resolve) => {
          if (stop.aborted) resolve({ value: undefined, done: true });
          else stop.addEventListener("abort", () => resolve({ value: undefined, done: true }));
        }),
    }),
  };
}

export async function probeClaude(input: ProbeInput): Promise<ProbeResult> {
  const stop = new AbortController();
  let proc: ProviderProcess | null = null;
  const q = query({
    prompt: idlePrompt(stop.signal),
    options: {
      pathToClaudeCodeExecutable: input.executablePath,
      cwd: input.cwd,
      env: input.env,
      spawnClaudeCodeProcess: (o) => {
        const b = bridgeSpawn(input.launcher, o, () => {});
        proc = b.proc;
        return b.sdk;
      },
      // No settings files means no SessionStart hooks, plugins or user MCP servers.
      settingSources: [],
      mcpServers: {},
      ...(managedMcpPresent(input.platform) ? {} : { strictMcpConfig: true }),
      persistSession: false,
      tools: [],
      allowedTools: [],
    },
  });
  // Drain the iterator so the transport runs; a probe yields nothing worth reading.
  const drained = (async () => {
    try {
      for await (const _ of { [Symbol.asyncIterator]: () => q }) {
        // nothing
      }
    } catch {
      // The close below ends it.
    }
  })();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Claude Code didn't finish starting in time.")),
      input.timeoutMs ?? PROBE_TIMEOUT_MS,
    );
  });
  const aborted = new Promise<never>((_, reject) => {
    input.signal?.addEventListener("abort", () => reject(new Error("probe cancelled")));
  });
  try {
    const init = await Promise.race([q.initializationResult(), deadline, aborted]);
    const raw = init as unknown as { account?: unknown; claude_code_version?: unknown };
    const result: ProbeResult = {
      account: raw.account ?? (await q.accountInfo().catch(() => null)),
      models: Array.isArray(init.models) ? init.models : [],
      version: typeof raw.claude_code_version === "string" ? raw.claude_code_version : null,
    };
    if (input.usage) result.usage = await readUsage(q, aborted);
    return result;
  } finally {
    clearTimeout(timer);
    stop.abort();
    q.close();
    // Some inits keep refreshing a model cache after answering; never let one outlive the probe.
    const p = proc as ProviderProcess | null;
    if (p && !p.hasExited()) {
      const gone = await Promise.race([p.exited.then(() => true), sleep(2_000).then(() => false)]);
      if (!gone) p.kill();
    }
    await Promise.race([drained, sleep(1_000)]);
  }
}

/**
 * The plan-limits read: skip the scan of local transcripts, which outlasts any deadline with
 * large histories. Experimental in the SDK, so a missing method or a failure reads as unknown.
 * quirk: CLAUDE-048
 */
async function readUsage(q: ReturnType<typeof query>, aborted: Promise<never>): Promise<unknown> {
  const read = (q as Partial<typeof q>).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
  if (typeof read !== "function") return null;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      read.call(q, { skipBehaviors: true }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), USAGE_TIMEOUT_MS);
      }),
      aborted,
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref());

/**
 * A row's name. On an API key Claude Code calls its aliases just "Opus", so the version comes from the
 * model the alias stands for: "claude-opus-5-6" is "Opus 5.6".
 * quirk: CLAUDE-081
 */
function labelOf(m: ModelInfo): string {
  const label = m.displayName || m.value;
  const [, family, version] =
    /^claude-([a-z]+)-(\d+(?:-\d{1,2})?)(?!\d)/.exec(m.resolvedModel ?? "") ?? [];
  if (!version || label.toLowerCase() !== family) return label;
  return `${label} ${version.replace("-", ".")}`;
}

/** The catalog Mythra shows: the CLI's own rows, minus its "default" alias row. */
export function toProviderModels(models: readonly ModelInfo[]): ProviderModel[] {
  const target = models.find((m) => m.value === "default")?.resolvedModel;
  const out: ProviderModel[] = [];
  for (const m of models) {
    if (!m.value || m.value === "default") continue;
    const isDefault = !!target && (m.value === target || m.resolvedModel === target);
    out.push({
      id: m.value,
      label: labelOf(m),
      ...(m.supportedEffortLevels?.length ? { efforts: [...m.supportedEffortLevels] } : {}),
      ...(m.resolvedModel ? { pricingKey: m.resolvedModel } : {}),
      ...(isDefault && !out.some((o) => o.default) ? { default: true } : {}),
    });
  }
  return out;
}
