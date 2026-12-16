import type { AppSettings, Project } from "../../types";
import {
  DEFAULT_LM_STUDIO_BASE_URL, DEFAULT_SETTINGS, sanitizeAutoArchiveSubagentThreads,
  sanitizeChatFont, sanitizeEffortSlider, sanitizeEscapeStopsRun, sanitizeParentFollowUpLimit,
  sanitizeTerminalTimeoutMinutes, sanitizeThemeId,
} from "../appConfig";
import {
  crewSafeConcurrency, sanitizeChildAgentPresets, sanitizeChildAgentSettings,
  sanitizeProjectSubagentOverrides, sanitizeSubagentCrewMode, sanitizeSubagentModelGuidance,
  sanitizeSubagentOpenRouterModels,
} from "../childAgents";
import { sanitizeProjectDefaultOverrides } from "../projectDefaults";
import { sanitizeProjectRunOverrides } from "../projectRun";
import { sanitizeProjectCheckOverrides } from "../projectChecks";
import { sanitizeOpenAiCustomBaseUrl, sanitizeOpenAiCustomModels } from "../openaiCustom";
import { sortProjectsByPin } from "../projectOrdering";
import { sanitizeUsageDisplay } from "../providerUsage";
import { modelForProvider } from "../threadProvider";
import { sanitizeTranscriptionSettings } from "../transcription";
import { resolveReasoningEffort, sanitizeComposerReasoningEffort } from "./providerSettings";

export function normalizeProjects(projects: Project[]): Project[] {
  const defaults = sanitizeProjectDefaultOverrides(sanitizeProjectSubagentOverrides(projects));
  return sortProjectsByPin(sanitizeProjectCheckOverrides(sanitizeProjectRunOverrides(defaults)));
}

/** Apply the existing startup migration once, after native storage hydration.
 * It never writes a default over a user's saved preferences. */
export function normalizeWorkspaceSettings(raw: Partial<AppSettings>): AppSettings {
  const stored = {
    ...raw,
    defaultModelExplicit: raw.defaultModelExplicit === true,
    warnOnMaxReasoning: raw.warnOnMaxReasoning !== false,
    managedSubagentV2: raw.managedSubagentV2 === true,
    automaticGitInitialization: raw.automaticGitInitialization === true,
    transcription: sanitizeTranscriptionSettings(raw.transcription),
  };
  const childAgents = sanitizeChildAgentSettings(stored.childAgents);
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    escapeStopsRun: sanitizeEscapeStopsRun(stored.escapeStopsRun),
    terminalTimeoutMinutes: sanitizeTerminalTimeoutMinutes(stored.terminalTimeoutMinutes),
    automaticThreadTitles: stored.automaticThreadTitles === true,
    threadTitleProvider: ["openai", "claude", "cursor", "openai_custom", "openrouter", "lmstudio"].includes(stored.threadTitleProvider ?? "") ? stored.threadTitleProvider! : "openai",
    threadTitleModel: typeof stored.threadTitleModel === "string" ? stored.threadTitleModel.slice(0, 160) : "",
    openAiLogo: stored.openAiLogo === "codex" ? "codex" : "openai",
    claudeLogo: stored.claudeLogo === "anthropic" ? "anthropic" : "claude",
    cursorLogo: stored.cursorLogo === "app-dark" ? "app-dark" : "cube",
    subagentMax: crewSafeConcurrency(Number(stored.subagentMax) || DEFAULT_SETTINGS.subagentMax, childAgents),
    autoArchiveSubagentThreads: sanitizeAutoArchiveSubagentThreads(stored.autoArchiveSubagentThreads),
    parentFollowUpLimit: sanitizeParentFollowUpLimit(stored.parentFollowUpLimit),
    childAgents,
    childAgentPresets: sanitizeChildAgentPresets(stored.childAgentPresets),
    subagentCrewMode: sanitizeSubagentCrewMode(stored.subagentCrewMode),
    defaultCrewId: typeof stored.defaultCrewId === "string" ? stored.defaultCrewId : undefined,
    subagentModelGuidance: sanitizeSubagentModelGuidance(stored.subagentModelGuidance),
    subagentOpenRouterModels: sanitizeSubagentOpenRouterModels(stored.subagentOpenRouterModels),
    model: modelForProvider(stored.provider ?? DEFAULT_SETTINGS.provider, stored.model ?? DEFAULT_SETTINGS.model),
    reasoningEffort: sanitizeComposerReasoningEffort(stored.reasoningEffort),
    ultra: false,
    lmStudioBaseUrl: stored.lmStudioBaseUrl?.trim() || DEFAULT_LM_STUDIO_BASE_URL,
    openaiCustomBaseUrl: sanitizeOpenAiCustomBaseUrl(stored.openaiCustomBaseUrl),
    openaiCustomModels: sanitizeOpenAiCustomModels(stored.openaiCustomModels),
    openaiCustomEffort: stored.openaiCustomEffort === undefined ? undefined : resolveReasoningEffort("openai_custom", stored.openaiCustomEffort),
    theme: sanitizeThemeId(stored.theme),
    themeMotion: stored.themeMotion === "paused" ? "paused" : "on",
    themePauseInBackground: stored.themePauseInBackground !== false,
    customThemeTools: stored.customThemeTools !== false,
    projectControlTools: stored.projectControlTools !== false,
    autoLoadWebImages: stored.autoLoadWebImages !== false,
    customThemeScreenshots: stored.customThemeScreenshots !== false,
    themeDesignerProvider: ["openai", "claude", "cursor", "openai_custom", "openrouter", "lmstudio"].includes(stored.themeDesignerProvider ?? "") ? stored.themeDesignerProvider : undefined,
    themeDesignerModel: typeof stored.themeDesignerModel === "string" ? stored.themeDesignerModel.slice(0, 160) : undefined,
    effortSlider: sanitizeEffortSlider(stored.effortSlider),
    chatFont: sanitizeChatFont(stored.chatFont),
    uiScale: Math.min(150, Math.max(80, Number(stored.uiScale) || DEFAULT_SETTINGS.uiScale)),
    usageDisplay: sanitizeUsageDisplay(stored.usageDisplay),
  };
}
