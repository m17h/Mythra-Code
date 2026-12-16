import type { CustomAgentProfile, PermissionMode, ProjectCheckCommand, ProjectRunCommand, ScheduleRunSettings } from "../types";
import type { ChildAgentBridgeLaunch } from "./agentBridge";
import type { JsonObject } from "./codex";
import { MYTHRA_CODE_NATIVE_DELEGATION_POLICY, MYTHRA_CODE_NO_DELEGATION_POLICY, mythraCodeDeveloperInstructions, type CheckButtonPromptContext, type RunButtonPromptContext, type ThemeToolsPromptContext } from "./completionPrompt";
import { RUN_COMMAND_TOOL } from "./projectRun";
import { CHECK_COMMAND_TOOL } from "./projectChecks";
import { APP_TOOLS, appToolsPromptState } from "./appTools/tools";
import { DEFAULT_LM_STUDIO_BASE_URL } from "./appConfig";
import { isRoutedProvider, LM_STUDIO_RUNTIME_PROVIDER_ID, runtimeModelProviderId } from "./providerIds";
import { nativeSubagentOptionsError, nativeSubagentVersionAtLeast, parentAutoCompactionUnavailableReason, sanitizeNativeSubagentMax, sanitizeNativeSubagentOptions } from "./threadSubagentSettings";

/** First runtime whose V2 config and spawn model overrides we have verified. */
export const NATIVE_CODEX_MINIMUM_VERSION = "0.161.0";

export function nativeCodexSubagentUnavailableReason(version: string | null | undefined): string | null {
  if (nativeSubagentVersionAtLeast(version, [0, 161, 0])) return null;
  return `Native Codex sub-agents need Codex ${NATIVE_CODEX_MINIMUM_VERSION} or newer. Update Codex before using this mode.`;
}

export function normalizeNativeSubagentMax(value: number | undefined): number {
  return sanitizeNativeSubagentMax(value);
}

function nativeCodexDelegation(run: ScheduleRunSettings): boolean {
  return run.provider === "openai" && run.subagentsEnabled && run.subagentEngine === "native";
}

export function normalizeLmStudioBaseUrl(value: string | null | undefined): string {
  const trimmed = value?.trim().replace(/\/+$/, "") || DEFAULT_LM_STUDIO_BASE_URL;
  return /\/v1$/i.test(trimmed) ? trimmed : `${trimmed}/v1`;
}

function lmStudioProviderConfig(run: ScheduleRunSettings): JsonObject {
  if (run.provider !== "lmstudio") return {};
  return {
    model_providers: {
      // Never key this on the app's `lmstudio` id — Codex reserves it.
      [LM_STUDIO_RUNTIME_PROVIDER_ID]: {
        name: "LM Studio",
        base_url: normalizeLmStudioBaseUrl(run.lmStudioBaseUrl),
        env_key: "LMSTUDIO_API_KEY",
        env_key_instructions: "Configure the optional LM Studio API token in Mythra Code Settings.",
        wire_api: "responses",
      },
    },
  };
}

export function commandSandbox(permission: PermissionMode, cwd: string, additionalWritableRoots: string[] = []): JsonObject {
  if (permission === "full") return { type: "dangerFullAccess" };
  if (permission === "read-only") return { type: "readOnly", networkAccess: false };
  return { type: "workspaceWrite", writableRoots: [cwd, ...additionalWritableRoots], networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
}

export function sandboxMode(permission: PermissionMode): string {
  if (permission === "read-only") return "read-only";
  if (permission === "full") return "danger-full-access";
  return "workspace-write";
}

export function customAgentConfig(agents: CustomAgentProfile[]): Record<string, JsonObject> {
  return Object.fromEntries(agents.filter((agent) => agent.enabled).map((agent) => [
    agent.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || agent.id,
    {
      description: agent.description,
      instructions: agent.instructions,
      model: agent.model,
      model_reasoning_effort: agent.reasoningEffort,
    },
  ]));
}

export interface ThreadStartOptions {
  serviceName?: string;
  customAgents?: CustomAgentProfile[];
  modelContextWindow?: number;
  /** Non-interactive threads (scheduled runs) never issue approval requests,
   *  because nobody is guaranteed to be present to answer them. */
  interactive: boolean;
  /** Managed turns send their current instruction snapshot separately, without a sticky duplicate. */
  perTurnSystemPrompt?: boolean;
  additionalWorkspaceRoots?: string[];
  /**
   * Cross-provider delegation bridge. Attached only to a root thread, which is
   * what keeps sub-agent depth at one: a child's runtime is started without it
   * and therefore has no delegation tools at all.
   */
  childAgentBridge?: ChildAgentBridgeLaunch;
  /** The project's Run button command, so the model can describe and update it. */
  projectRunCommand?: ProjectRunCommand | null;
  projectCheckCommand?: ProjectCheckCommand | null;
  /**
   * Running Codex version (`runtimeStatus.runningVersion ?? version`). Gates
   * config keys only some runtimes understand; omitted means "unknown", and
   * unknown never receives them.
   */
  codexVersion?: string | null;
  /** This is a "Design a theme with AI" conversation. */
  themeDesigner?: boolean;
}

function runButtonContext(options: Pick<ThreadStartOptions, "childAgentBridge" | "projectRunCommand">): RunButtonPromptContext {
  return {
    toolAvailable: Boolean(options.childAgentBridge?.toolNames.includes(RUN_COMMAND_TOOL)),
    commitMessageToolAvailable: Boolean(options.childAgentBridge?.toolNames.includes("set_commit_message")),
    appTools: appToolsPromptState(options.childAgentBridge?.toolNames),
    run: options.projectRunCommand ?? null,
  };
}

/** Theme guidance follows the tools actually registered on this bridge. */
function themeToolsContext(options: Pick<ThreadStartOptions, "childAgentBridge" | "themeDesigner">): ThemeToolsPromptContext {
  return {
    toolsAvailable: Boolean(options.childAgentBridge?.toolNames.includes("create_custom_theme")),
    designer: options.themeDesigner === true,
  };
}

function checkButtonContext(options: Pick<ThreadStartOptions, "childAgentBridge" | "projectCheckCommand">): CheckButtonPromptContext {
  return {
    toolAvailable: Boolean(options.childAgentBridge?.toolNames.includes(CHECK_COMMAND_TOOL)),
    check: options.projectCheckCommand ?? null,
  };
}

/** The eight app-appearance tools the bridge exposes when theme tools are on. */
export const THEME_BRIDGE_TOOL_NAMES = [
  "get_theme_design_kit", "list_custom_themes", "get_custom_theme", "create_custom_theme",
  "update_custom_theme", "undo_custom_theme", "apply_custom_theme", "capture_app_screenshot",
] as const;

/**
 * Oldest Codex verified (offline, 2026-11-18) to parse
 * `mcp_servers.<server>.tools.<tool>.approval_mode = "approve"`: 0.167.0 and
 * 0.167.1 both carry `McpServerToolConfig { approval_mode }` and the
 * `AppToolApproval` value `approve`, which their own "Allow and don't ask me
 * again" choice writes. Older runtimes are left without the key, so an
 * unknown field can never break thread start; there the user is asked.
 */
export const CODEX_MCP_TOOL_APPROVAL_MINIMUM_VERSION = "0.167.0";

/**
 * Codex 0.172 no longer reads `multi_agent_mode` and reports it as an
 * unrecognized setting at the top of every new thread. Older or unknown
 * runtimes still receive the hint, so their behavior is unchanged.
 */
export function codexReadsMultiAgentMode(version: string | null | undefined): boolean {
  return !nativeSubagentVersionAtLeast(version, [0, 172, 0]);
}

export function codexSupportsMcpToolApproval(version: string | null | undefined): boolean {
  return nativeSubagentVersionAtLeast(version, [0, 167, 0]);
}

/**
 * Registers the Mythra Code delegation bridge as a per-thread MCP server.
 * Theme tools are app-appearance changes the user can always undo, so on a
 * Codex version that supports it each one is approved without a prompt in
 * every permission mode. Project control tools are approved the same way
 * because Mythra Code asks the user itself before a start in Ask to act.
 * Every other bridge tool keeps Codex's normal policy.
 */
export function childAgentMcpConfig(bridge: ChildAgentBridgeLaunch | undefined, codexVersion?: string | null): JsonObject {
  if (!bridge) return {};
  const approvedTools = [...THEME_BRIDGE_TOOL_NAMES, ...APP_TOOLS].filter((tool) => bridge.toolNames.includes(tool));
  return {
    mcp_servers: {
      // Collection returns within 45 seconds, while a cold provider spawn may
      // legitimately take several minutes. Codex otherwise gives every MCP
      // tool the same 60-second default timeout.
      [bridge.name]: {
        command: bridge.command,
        args: bridge.args,
        startup_timeout_sec: 30,
        tool_timeout_sec: 310,
        ...(approvedTools.length && codexSupportsMcpToolApproval(codexVersion) ? {
          tools: Object.fromEntries(approvedTools.map((tool) => [tool, { approval_mode: "approve" }])),
        } : {}),
      },
    },
  };
}

/**
 * Third-party providers should only receive the local coding surface that
 * Codex owns (shell, files, approvals, agents, and user-configured MCP).
 * ChatGPT connected-app tools are fetched independently by the runtime and
 * can contain provider-specific schemas that OpenRouter destinations reject.
 */
export function threadRuntimeConfig(run: ScheduleRunSettings, options: Partial<Pick<ThreadStartOptions, "interactive" | "customAgents" | "modelContextWindow" | "childAgentBridge" | "projectRunCommand" | "projectCheckCommand" | "codexVersion" | "themeDesigner">> = {}): JsonObject {
  const compactError = parentAutoCompactionUnavailableReason(run.provider, run.autoCompactTokens);
  if (compactError) throw new Error(compactError);
  const contextWindow = Number(options.modelContextWindow);
  const nativeDelegation = nativeCodexDelegation(run);
  const nativeMax = normalizeNativeSubagentMax(run.nativeSubagentMax);
  const nativeOptionsError = nativeDelegation ? nativeSubagentOptionsError(run.provider, run.nativeSubagentOptions) : null;
  if (nativeOptionsError) throw new Error(nativeOptionsError);
  const nativeOptions = nativeDelegation ? sanitizeNativeSubagentOptions(run.nativeSubagentOptions)?.codex : undefined;
  if (nativeOptions?.autoCompactTokens !== undefined) throw new Error("The Codex CLI currently shares the parent compaction setting with native workers. Reset child compaction to inherited, or use Mythra Code for independent worker windows.");
  const mythraDelegation = Boolean(options.childAgentBridge?.toolNames.includes("spawn_mythra_agent"));
  const mythraSettings = Boolean(options.childAgentBridge?.toolNames.includes("propose_agent_settings"));
  const collaborationV2 = !nativeDelegation && mythraDelegation && Boolean(options.childAgentBridge?.toolNames.includes("send_agent_message")
    && options.childAgentBridge?.toolNames.includes("accept_agent"));
  if (nativeDelegation && mythraDelegation) {
    throw new Error("Native sub-agents cannot share a thread with the Mythra Code spawning bridge. Refresh this thread's sub-agent setup before sending.");
  }
  const effort = runEffort(run);
  return {
    ...childAgentMcpConfig(options.childAgentBridge, options.codexVersion),
    ...lmStudioProviderConfig(run),
    ...(nativeDelegation ? { model_provider: "openai" } : {}),
    // The app supplies selected root files freshly per turn. Native discovery
    // would duplicate them and could read unrelated parent/global instructions.
    project_doc_max_bytes: 0,
    project_doc_fallback_filenames: [],
    // Older runtimes use this mode hint; 0.172 and newer reject it as an
    // unknown key, so it is only sent where it is still read. A thread
    // without spawn_mythra_agent (children, plain chats) pins the custom
    // mode with a one-line policy instead of the spawn guidance.
    ...(codexReadsMultiAgentMode(options.codexVersion) ? {
      multi_agent_mode: nativeDelegation ? "explicitRequestOnly"
        : { custom: mythraDelegation ? MYTHRA_CODE_NATIVE_DELEGATION_POLICY : MYTHRA_CODE_NO_DELEGATION_POLICY },
    } : {}),
    developer_instructions: mythraCodeDeveloperInstructions(mythraDelegation, mythraSettings, runButtonContext(options), checkButtonContext(options), nativeDelegation, collaborationV2, false, themeToolsContext(options)),
    ...(effort ? { model_reasoning_effort: effort } : {}),
    ...(run.autoCompactTokens !== undefined ? {
      // Own context only. Native Codex workers inherit this runtime policy;
      // separate Mythra workers supply their own approved target preference.
      model_auto_compact_token_limit: run.autoCompactTokens,
      model_auto_compact_token_limit_scope: "total",
    } : {}),
    ...(isRoutedProvider(run.provider) && Number.isFinite(contextWindow) && contextWindow > 0
      ? { model_context_window: Math.floor(contextWindow) }
      : {}),
    agents: {
      enabled: nativeDelegation,
      // Native and Mythra budgets are independent settings and never active
      // together. Only the canonical name: Codex treats `max_threads` as an
      // alias of it, so sending both is a duplicate field and Codex rejects
      // the whole block with a warning.
      max_concurrent_threads_per_session: nativeDelegation ? nativeMax : 1,
      // V1 compatibility only; V2 owns its descendants and ignores this cap.
      max_depth: 1,
      ...(nativeOptions?.model ? { default_subagent_model: nativeOptions.model } : {}),
      ...(nativeOptions?.reasoningEffort ? { default_subagent_reasoning_effort: nativeOptions.reasoningEffort } : {}),
      ...(!nativeDelegation ? customAgentConfig(options.customAgents ?? []) : {}),
    },
    // default_mode_request_user_input is still marked under development, and
    // Codex would otherwise warn about it at the top of every new thread.
    ...(run.provider === "openai" ? { suppress_unstable_features_warning: true } : {}),
    features: {
      ...(run.provider === "openai" ? { default_mode_request_user_input: options.interactive !== false } : {}),
      multi_agent: nativeDelegation,
      multi_agent_v2: nativeDelegation ? {
        enabled: true,
        expose_spawn_agent_model_overrides: true,
        // Codex 0.161 V2 counts the root, unlike agents' child-only limit.
        max_concurrent_threads_per_session: nativeMax + 1,
      } : false,
      ...(isRoutedProvider(run.provider) ? { apps: false, remote_plugin: false } : {}),
    },
    ...(isRoutedProvider(run.provider) ? { apps: { _default: { enabled: false } } } : {}),
  };
}

export function threadStartParams(run: ScheduleRunSettings, cwd: string, options: ThreadStartOptions): JsonObject {
  const developerInstructions = mythraCodeDeveloperInstructions(
    Boolean(options.childAgentBridge?.toolNames.includes("spawn_mythra_agent")),
    Boolean(options.childAgentBridge?.toolNames.includes("propose_agent_settings")),
    runButtonContext(options),
    checkButtonContext(options),
    nativeCodexDelegation(run),
    Boolean(options.childAgentBridge?.toolNames.includes("send_agent_message")
      && options.childAgentBridge?.toolNames.includes("accept_agent")),
    false,
    themeToolsContext(options),
  );
  const params: JsonObject = {
    cwd,
    runtimeWorkspaceRoots: [cwd, ...(options.additionalWorkspaceRoots ?? [])],
    sandbox: sandboxMode(run.permission),
    approvalPolicy: options.interactive && run.permission === "ask" ? "on-request" : "never",
    // Explicit empty preserves the app's historical no-prompt behavior rather
    // than restoring Codex's default base. The current snapshot is sent by turn/start.
    baseInstructions: options.perTurnSystemPrompt ? "" : run.systemPrompt,
    developerInstructions,
    config: threadRuntimeConfig(run, options),
    serviceName: options.serviceName ?? "Mythra Code",
    serviceTier: run.serviceTier,
  };
  if (run.model.trim()) params.model = run.model.trim();
  const modelProvider = runtimeModelProviderId(run.provider);
  if (modelProvider) params.modelProvider = modelProvider;
  return params;
}

export function threadResumeParams(
  run: ScheduleRunSettings,
  threadId: string,
  cwd: string,
  options: Partial<Pick<ThreadStartOptions, "interactive" | "perTurnSystemPrompt" | "customAgents" | "modelContextWindow" | "additionalWorkspaceRoots" | "childAgentBridge" | "projectRunCommand" | "projectCheckCommand" | "codexVersion" | "themeDesigner">> & {
    excludeTurns?: boolean;
    /**
     * Re-send the whole runtime config even with no bridge attached. This is
     * how a freshly loaded Codex thread learns that sub-agents were switched
     * on — or off — partway through a conversation. A thread already loaded
     * in app-server requires a managed runtime refresh before this resume.
     */
    refreshRuntimeConfig?: boolean;
  } = {},
): JsonObject {
  const developerInstructions = mythraCodeDeveloperInstructions(
    Boolean(options.childAgentBridge?.toolNames.includes("spawn_mythra_agent")),
    Boolean(options.childAgentBridge?.toolNames.includes("propose_agent_settings")),
    runButtonContext(options),
    checkButtonContext(options),
    nativeCodexDelegation(run),
    Boolean(options.childAgentBridge?.toolNames.includes("send_agent_message")
      && options.childAgentBridge?.toolNames.includes("accept_agent")),
    false,
    themeToolsContext(options),
  );
  const modelProvider = runtimeModelProviderId(run.provider);
  return {
    threadId,
    cwd,
    runtimeWorkspaceRoots: [cwd, ...(options.additionalWorkspaceRoots ?? [])],
    // A thread may have been created under a different permission mode. Resume
    // it with the mode currently shown in the composer so a stale `on-request`
    // policy cannot survive after the user switches to Full access.
    approvalPolicy: options.interactive !== false && run.permission === "ask" ? "on-request" : "never",
    sandbox: sandboxMode(run.permission),
    // Honored when a durable thread is genuinely loaded into this process.
    // Already-loaded threads ignore this; current turn instructions use the
    // collaboration-mode override below instead of restarting shared runtime.
    baseInstructions: options.perTurnSystemPrompt ? "" : run.systemPrompt,
    developerInstructions,
    ...(options.excludeTurns ? { excludeTurns: true } : {}),
    ...(modelProvider ? { modelProvider } : {}),
    ...(isRoutedProvider(run.provider) || run.subagentEngine === "native" || options.childAgentBridge || options.refreshRuntimeConfig
      ? { config: threadRuntimeConfig(run, options) }
      : {}),
  };
}

export interface TurnSystemPromptOptions {
  /** Fully prepared current prompt (instruction files, skills, learned preferences). Empty explicitly clears it. */
  systemPrompt?: string;
  /** Actual thread/start or thread/resume response model when the run uses a default. */
  model?: string;
  /** Current Mythra tool/delegation guidance, which mode overrides replace. */
  developerInstructions?: string;
}

function objectValue(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}

/**
 * Current instruction state (instruction files plus Mythra Code guidance),
 * delivered in the developer channel supported by Codex's per-turn
 * experimental API. Loaded-thread resume does not replace
 * base instructions. Prior overrides remain historical conversation items,
 * so every managed turn must carry its current snapshot, including clearing.
 */
export function withCurrentSystemPrompt(params: JsonObject, systemPrompt: string, currentModel?: string, developerInstructions?: string): JsonObject {
  const mode = objectValue(params.collaborationMode);
  const settings = objectValue(mode.settings);
  const selected = typeof params.model === "string" ? params.model.trim() : "";
  const model = selected || currentModel?.trim() || (typeof settings.model === "string" ? settings.model.trim() : "");
  if (!model) throw new Error("Mythra Code could not identify this thread's current model. Select a model before sending current system instructions.");
  const existing = typeof settings.developer_instructions === "string" ? settings.developer_instructions : "";
  const instructions = [
    existing,
    // collaborationMode supersedes thread developer instructions in the
    // actual app-server schema. Include the current app-owned guide here;
    // callers pass tool guidance only for their real active bridge surface.
    developerInstructions ?? mythraCodeDeveloperInstructions(false),
    "Mythra Code current instruction snapshot for this turn. The latest such snapshot is authoritative: it supersedes earlier instruction snapshots (including earlier copies of global or project instruction files and earlier Mythra Code app system prompts), resolved system-skill envelopes, and unresolved @skill selections from earlier snapshots. Earlier snapshots can remain in conversation history; do not treat instructions or skill selections they no longer contain as current requirements. User-message skills and instructions remain valid independently. Native permissions, delegation policy, and other instructions outside this snapshot remain in force.",
    systemPrompt.trim() ? `Current effective instructions (instruction files plus Mythra Code guidance):\n${systemPrompt}` : "Current effective instructions: none. No instruction file, learned preference or system-selected skill applies to this turn.",
  ].filter(Boolean).join("\n\n");
  return {
    ...params,
    collaborationMode: {
      ...mode,
      mode: mode.mode === "plan" ? "plan" : "default",
      settings: {
        ...settings,
        model,
        reasoning_effort: params.effort ?? settings.reasoning_effort ?? null,
        developer_instructions: instructions,
      },
    },
  };
}

/**
 * The effort a run sends, or undefined for none. "default" leaves it to the
 * model. Codex quietly turns `ultra` into `medium` for a model it doesn't
 * know, so OpenAI Experimental stops at `max`.
 */
function runEffort(run: Pick<ScheduleRunSettings, "provider" | "reasoningEffort" | "ultra">): string | undefined {
  if (run.reasoningEffort === "default" && !run.ultra) return undefined;
  const ultra = run.ultra || run.reasoningEffort === "ultra";
  return ultra ? run.provider === "openai_custom" ? "max" : "ultra" : run.reasoningEffort;
}

export function turnStartParams(
  run: ScheduleRunSettings,
  threadId: string,
  cwd: string,
  input: JsonObject[],
  additionalWritableRoots: string[] = [],
  interactive = true,
  instructions: TurnSystemPromptOptions = {},
): JsonObject {
  const params: JsonObject = {
    threadId,
    input,
    cwd,
    runtimeWorkspaceRoots: [cwd, ...additionalWritableRoots],
    // Both values are sticky in Codex app-server. Always override them
    // together on every turn so the visible permission mode is authoritative,
    // including for threads that were originally created with Ask to act.
    approvalPolicy: interactive && run.permission === "ask" ? "on-request" : "never",
    sandboxPolicy: commandSandbox(run.permission, cwd, additionalWritableRoots),
    model: run.model.trim() || undefined,
    effort: runEffort(run),
    serviceTier: run.serviceTier,
  };
  // An omitted effort keeps the thread's previous one. Only the null that
  // collaborationMode carries clears it, so this provider always sends one.
  const systemPrompt = instructions.systemPrompt ?? (run.provider === "openai_custom" ? run.systemPrompt : undefined);
  return systemPrompt === undefined ? params : withCurrentSystemPrompt(params, systemPrompt, instructions.model,
    instructions.developerInstructions ?? mythraCodeDeveloperInstructions(false, false, undefined, undefined, nativeCodexDelegation(run)));
}

export function scheduleRunSnapshot(settings: ScheduleRunSettings & { openaiCustomEffort?: ScheduleRunSettings["reasoningEffort"] }): ScheduleRunSettings {
  const compactError = parentAutoCompactionUnavailableReason(settings.provider, settings.autoCompactTokens);
  if (compactError) throw new Error(compactError);
  const nativeOptionsError = nativeCodexDelegation(settings) ? nativeSubagentOptionsError(settings.provider, settings.nativeSubagentOptions) : null;
  if (nativeOptionsError) throw new Error(nativeOptionsError);
  return {
    provider: settings.provider,
    model: settings.model,
    ...(settings.autoCompactTokens !== undefined ? { autoCompactTokens: settings.autoCompactTokens } : {}),
    lmStudioBaseUrl: normalizeLmStudioBaseUrl(settings.lmStudioBaseUrl),
    permission: settings.permission,
    // No prompt text is captured: each run reads the instruction files fresh.
    systemPrompt: "",
    subagentsEnabled: settings.subagentsEnabled,
    subagentMax: settings.subagentMax,
    subagentEngine: settings.subagentEngine,
    nativeSubagentMax: settings.nativeSubagentMax,
    nativeSubagentOptions: sanitizeNativeSubagentOptions(settings.nativeSubagentOptions),
    // Taken from app settings, where this provider keeps its own effort.
    reasoningEffort: settings.provider === "openai_custom" ? settings.openaiCustomEffort ?? "default" : settings.reasoningEffort,
    ultra: settings.ultra,
    serviceTier: settings.serviceTier,
  };
}
