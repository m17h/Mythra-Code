import type { AppSettings, Project, Provider, Thread, ThreadReasoning, ThreadSubagentSettings } from "../../types";
import { DEFAULT_OPENAI_MODEL, DEFAULT_SETTINGS } from "../appConfig";
import { childAgentPolicyForThread, settingsWithoutChildDelegation, settingsWithProjectSubagents, type ChildAgentPolicy } from "../childAgents";
import type { LMStudioModel } from "../lmStudio";
import type { OwnershipLinks } from "../nativeAgentLinks";
import type { OpenAiCustomModel } from "../openaiCustom";
import type { OpenRouterModel } from "../openRouterCatalog";
import type { PendingFirstPrompt } from "../pendingFirstPrompt";
import { isSubAgentThread } from "../threadList";
import { modelForProvider, providerFromThread } from "../threadProvider";
import { nativeSubagentUnavailableReason, sanitizeNativeSubagentMax, settingsForThreadSubagents } from "../threadSubagentSettings";

const COMPOSER_REASONING_EFFORTS: ThreadReasoning["reasoningEffort"][] = ["low", "medium", "high", "xhigh", "max"];

export function sanitizeComposerReasoningEffort(
  value: unknown,
  fallback: ThreadReasoning["reasoningEffort"] = DEFAULT_SETTINGS.reasoningEffort,
): ThreadReasoning["reasoningEffort"] {
  if (value === "ultra") return "max";
  return COMPOSER_REASONING_EFFORTS.includes(value as ThreadReasoning["reasoningEffort"])
    ? value as ThreadReasoning["reasoningEffort"]
    : fallback;
}

/**
 * The effort a turn uses. Only OpenAI Experimental can leave it to the model
 * ("default"), because nothing is known about what its models accept; its
 * choice never reaches another provider.
 */
export function resolveReasoningEffort(
  provider: Provider,
  remembered: unknown,
  settings: Pick<AppSettings, "reasoningEffort"> & Pick<Partial<AppSettings>, "openaiCustomEffort"> = DEFAULT_SETTINGS,
): ThreadReasoning["reasoningEffort"] {
  if (provider !== "openai_custom") return sanitizeComposerReasoningEffort(remembered ?? settings.reasoningEffort);
  const value = remembered ?? settings.openaiCustomEffort;
  return value === undefined || value === "default" ? "default" : sanitizeComposerReasoningEffort(value, "default");
}

/** Keep project policy independent of selection. A child can be on screen
 * while a root is being reopened, and only the child loses delegation. */
export function resolveProjectSettings(settings: AppSettings, project?: Project | null): AppSettings {
  const overrides = project?.overrides;
  const defaults = overrides?.defaults;
  const base = defaults ? { ...settings, provider: defaults.provider, model: defaults.model } : settings;
  return settingsWithProjectSubagents(base, overrides?.subagents);
}

/** Only an absent choice inherits the project model. An explicit blank
 * requests the selected provider's own default. */
export function resolveThreadModel(project: Pick<AppSettings, "model">, provider: Provider, choice?: string | null) {
  return modelForProvider(provider, choice ?? project.model);
}

interface ThreadPreferences {
  projectSettings: AppSettings;
  threadModels: Readonly<Record<string, string>>;
  threadReasoning: Readonly<Record<string, ThreadReasoning>>;
  threadSubagentSettings: Record<string, ThreadSubagentSettings | boolean>;
  childLinks: OwnershipLinks;
  childRootIds: ReadonlySet<string>;
}

interface ComposerSettingsInput extends ThreadPreferences {
  thread: Thread | null;
  hasProjectDefaults: boolean;
  latestOpenAiSol: string;
  firstPrompt?: Pick<PendingFirstPrompt, "provider" | "model"> | null;
  handoffProvider?: Provider;
  draftProvider: Provider | null;
  draftModel: string | null;
  draftSubagents: ThreadSubagentSettings;
  draftLimit?: number;
  /** Validated by the host. Keep the captured crew and model independent. */
  sharedPreferences?: Pick<AppSettings, "permission" | "serviceTier">;
}

export function resolveComposerSettings(input: ComposerSettingsInput): AppSettings {
  const { projectSettings: project, thread, firstPrompt, draftSubagents, draftLimit } = input;
  const id = thread?.id ?? null;
  // A first prompt can still own the displayed draft during preparation.
  const provider = thread ? providerFromThread(thread, project.provider)
    : firstPrompt?.provider ?? input.handoffProvider ?? input.draftProvider ?? project.provider;
  const model = id ? input.threadModels[id] : firstPrompt?.model ?? input.draftModel;
  const reasoning = id ? input.threadReasoning[id] : undefined;
  // An explicit provider switch requests the latest Sol with an empty model.
  // An untouched draft follows the catalog only for the implicit app default.
  const followsCatalog = provider === "openai" && !id && (model === ""
    || (model == null && !input.hasProjectDefaults && !project.defaultModelExplicit
      && (!project.model || project.model === DEFAULT_OPENAI_MODEL)));
  const draft = draftLimit === undefined ? draftSubagents : { ...draftSubagents, maxConcurrent: draftLimit };
  const resolved: AppSettings = {
    ...settingsForThreadSubagents(project, id, input.threadSubagentSettings, draft),
    ...input.sharedPreferences,
    provider,
    model: followsCatalog ? input.latestOpenAiSol : resolveThreadModel(project, provider, model),
    // Retired prompt text stays in storage. Each turn reads instruction files.
    systemPrompt: "",
    ...reasoning,
    reasoningEffort: resolveReasoningEffort(provider, reasoning?.reasoningEffort, project),
    ultra: false,
  };
  return thread && isSubAgentThread(thread, input.childLinks, input.childRootIds)
    ? settingsWithoutChildDelegation(resolved) : resolved;
}

type NativeRuntime = Pick<Parameters<typeof nativeSubagentUnavailableReason>[1],
  "codexRuntime" | "claudeRuntime" | "readiness" | "nativeReasoningEfforts">;

export function nativeDelegationAvailable(settings: AppSettings, runtime: NativeRuntime): boolean {
  return nativeSubagentUnavailableReason(settings.provider, {
    ...runtime,
    nativeOptions: settings.nativeSubagentOptions,
    nativeDefaultModel: settings.model,
    autoCompactTokens: settings.autoCompactTokens,
  }) === null;
}

interface ReopenedThreadInput extends ThreadPreferences {
  thread: Thread;
  provider: Provider;
  runtime: NativeRuntime;
}

/** Resume uses the target's recorded reasoning and current runtime support.
 * Draft choices and the previous conversation's host preferences never apply. */
export function resolveReopenedThreadSettings(input: ReopenedThreadInput) {
  const { projectSettings: project, provider, thread } = input;
  const settings: AppSettings = {
    ...settingsForThreadSubagents(project, thread.id, input.threadSubagentSettings),
    provider,
    model: resolveThreadModel(project, provider, input.threadModels[thread.id]),
    systemPrompt: "",
    ...input.threadReasoning[thread.id],
    ...(provider === "openai_custom" ? { reasoningEffort: resolveReasoningEffort(provider, input.threadReasoning[thread.id]?.reasoningEffort, project) } : {}),
  };
  const threadIsChild = isSubAgentThread(thread, input.childLinks, input.childRootIds);
  const threadProviderSettings = threadIsChild ? settingsWithoutChildDelegation(settings)
    : settings.subagentEngine === "native" && !nativeDelegationAvailable(settings, input.runtime)
      ? { ...settings, subagentsEnabled: false }
      : settings;
  return { threadIsChild, threadProviderSettings };
}

/** Only after bridge preparation is its captured concurrency limit known. */
export function resolveResumeSettings(settings: AppSettings, threadId: string, policies: Record<string, ChildAgentPolicy>, bridgeLimit?: number) {
  const subagentMax = settings.subagentEngine === "native"
    ? sanitizeNativeSubagentMax(settings.nativeSubagentMax)
    : bridgeLimit ?? childAgentPolicyForThread(policies, threadId)?.maxConcurrent ?? settings.subagentMax;
  return subagentMax === settings.subagentMax ? settings : { ...settings, subagentMax };
}

export function providerModelContextWindow(
  settings: Pick<AppSettings, "provider" | "model">,
  openRouterModels: readonly Pick<OpenRouterModel, "id" | "context_length">[],
  lmStudioModels: readonly Pick<LMStudioModel, "id" | "maxContextLength">[],
  openAiCustomModels: readonly Pick<OpenAiCustomModel, "id" | "contextWindow">[],
) {
  if (settings.provider === "openai_custom") return openAiCustomModels.find((entry) => entry.id === settings.model)?.contextWindow;
  if (settings.provider === "openrouter") return openRouterModels.find((entry) => entry.id === settings.model)?.context_length;
  if (settings.provider === "lmstudio") return lmStudioModels.find((entry) => entry.id === settings.model)?.maxContextLength;
  return undefined;
}
