import "./settings-base.css";
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowLeft, BookOpenCheck, Check, ChevronRight, Download, Keyboard, PanelRight, RotateCcw, SearchX, Trash2 } from "lucide-react";
import { ChatFontSettings } from "../ChatFontPicker";
import { confirmDialog } from "../../lib/confirmDialog";
import { formatKeys, formatShortcut } from "../../lib/shortcuts";
import { checkOpenRouterKey, exportDiagnostics, hasOpenRouterKey, rpc, saveLmStudioKey, saveOpenRouterKey, type CodexRuntimeStatus, type OpenRouterKeyCheck } from "../../lib/codex";
import { cancelClaudeLogin, isClaudeDefaultModel, visibleClaudeModels, type ClaudeModel, type ClaudeRuntimeStatus } from "../../lib/claude";
import { claudeUsesApiKey, codexAccountReady } from "../../lib/providerAuth";
import { ClaudeBillingPanel, OpenAiApiKeyPanel, useProviderAuthOperation } from "../ProviderApiKeyPanel";
import type { CursorModel, CursorRuntimeStatus } from "../../lib/cursor";
import { DEFAULT_LM_STUDIO_BASE_URL, DEFAULT_OPENAI_MODEL, DEFAULT_PARENT_FOLLOW_UP_LIMIT, DEFAULT_TERMINAL_TIMEOUT_MINUTES, EFFORT_SLIDER_STYLES, MAX_PARENT_FOLLOW_UP_LIMIT, MAX_TERMINAL_TIMEOUT_MINUTES, sanitizeParentFollowUpLimit, sanitizeTerminalTimeoutMinutes } from "../../lib/appConfig";
import { latestSolModel } from "../../lib/threadProvider";
import { friendlyError } from "../../lib/errors";
import { rebasePersistedIntent } from "../../hooks/usePersistedState";
import { AnthropicLogo, ClaudeLogo, CodexLogo, CursorDarkAppIcon, CursorLogo, ExperientialLogo, LmStudioLogo, OpenAILogo, OpenRouterLogo } from "../BrandLogos";
import type { LMStudioModel } from "../../lib/lmStudio";
import { mergeOpenAiCustomModels, normalizeOpenAiCustomBaseUrl, OPENAI_CUSTOM_NAME, OPENAI_CUSTOM_NO_MODELS, openAiCustomModelDetail } from "../../lib/openaiCustom";
import { OpenAiCustomPanel, type OpenAiCustomConnection } from "../OpenAiCustomPanel";
import type { AppUpdater } from "../../lib/appUpdater";
import {
  projectSubagentSettingsFromApp,
  providerSignInIssue,
  sanitizeChildAgentPresets,
  sanitizeProjectSubagentOverrides,
  sanitizeSubagentModelGuidance,
  sanitizeSubagentOpenRouterModels,
  sanitizeSubagentCrewMode,
  MAX_SUBAGENT_MODEL_GUIDANCE,
  MAX_SUBAGENT_MODEL_HINTS,
  MAX_CHILD_AGENT_PRESETS,
  type ChildAgentReadiness,
} from "../../lib/childAgents";
import type { LocalSkill } from "../../lib/skills";
import { legacyProjectInstructionBlocks, type InstructionFileDescriptor } from "../../lib/instructionFiles";
import type { WorkflowDefinition, WorkflowRunRecord } from "../../lib/workflows";
import { SubagentLimitStepper, SubagentPolicyEditor } from "../SubagentPolicyEditor";
import { SubagentModelGuidanceEditor, subagentModelGuidanceDraftChanged, type SubagentModelGuidanceDraft } from "../SubagentModelGuidanceEditor";
import { SubagentOpenRouterModels } from "../SubagentOpenRouterModels";
import { CrewModeChoice, CrewSettingsEditor } from "../SubAgentCrews";
import { CustomAgentsSettings, EMPTY_HARNESS_DRAFTS, McpServerSettings, QuickActionsSettings, type HarnessDrafts } from "../HarnessSettings";
import { rovingChoiceKeyDown, SettingInfo } from "../SettingsBits";
import { WorkflowManager } from "../WorkflowManager";
import { PreferenceLearningSettings } from "../PreferenceLearningSettings";
import { LanguageToolsSettings } from "../LanguageToolsSettings";
import { DevicesSettings } from "../remote/DevicesSettings";
import { LOCAL_MACHINE, useActiveMachine } from "../../lib/remote/activeMachine";
import { localMachineLabel, useRemoteDevices } from "../../lib/remote/devices";
import type { PreferenceHistoryProgress } from "../../hooks/usePreferenceLearning";
import { SkillLibrary } from "../SkillLibrary";
import { PromptsSettings } from "../PromptsSettings";
import { setPerformanceOverlayEnabled, usePerformanceOverlayEnabled } from "../../lib/performanceOverlay";
import { setTrayStatusEnabled, useTrayStatusEnabled, useKeepRunningOnClose, setKeepRunningOnClose } from "../../lib/trayStatus";
import { clearTurnContextReceipts, setTurnContextRecordingEnabled, useTurnContextReceiptCount, useTurnContextRecordingEnabled } from "../../lib/turnContextReceipts";
import { flushPendingStateWrites } from "../../lib/storage";
import type { McpView } from "../StudioDock";
import type { GitHubAccountStatus } from "../../lib/github";
import { FrontierPricingSettings } from "../FrontierPricingSettings";
import { TranscriptionSettings } from "../TranscriptionSettings";
import type {
  Account, AppSettings, ChatFont, CustomAgentProfile, EffortSliderStyle, Project, ProjectAction, PromptProfile, Provider,
  ScheduledTask, ScheduleRunRecord, ThemeId, SkillDependencyReport, UsageDisplayMode,
} from "../../types";
import { usagePercentLabel, type UsagePageLimit } from "../../lib/providerUsage";
import { ErrorBoundary } from "../ErrorBoundary";
import { PixelWorkingMark } from "../PixelWorkingMark";
import { CustomThemesSettings, ThemeMotionSettings, ThemeToolsSettings, type DeletedCustomTheme, type ThemeDesignerChoice } from "../CustomThemesSettings";
import { headSpec } from "../../lib/customThemes/store";
import { AppSelectMenu, type AppSelectOption } from "../AppSelectMenu";
import { ProjectProfiles } from "../ProjectProfiles";
import type { RuntimeModel } from "../composer/models";
import { openAiModelOptions } from "../composer/models";
import { favoriteModels, type ModelFavorites } from "../../lib/modelFavorites";
import type { ChildAgentModelCatalogs } from "../subAgentModelOptions";
import type { OpenRouterModel } from "../../lib/openRouterCatalog";
import { sanitizeProjectDefaultOverrides } from "../../lib/projectDefaults";
import { onboardingHandoff, settingsWithDefaultProvider, type OnboardingSettingsDraft } from "../../lib/onboardingSettings";
import type { DeveloperRuntimeUpdater } from "../../lib/runtimeUpdates";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { SearchField } from "../ui/Field";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Tabs } from "../ui/Tabs";
import { Select } from "../ui/Select";
import { EmptyState } from "../ui/EmptyState";
import { cx } from "../ui/cx";
import { useWidthBucket } from "../ui/useWidthBucket";
import { SettingRow, SettingStatus, SettingsBlock, SettingsFilter, SettingsGroup, type StatusTone } from "./SettingRow";
import {
  SETTINGS_NAV, SETTINGS_PAGES, SETTINGS_PAGE_ORDER, SETTINGS_ROWS, resolveSettingsTarget, searchSettingsRows,
  type SettingsOpenTarget, type SettingsPage, type SettingsRowEntry, type UsageTab,
} from "./settingsIndex";
import { PROVIDER_LABELS, PROVIDER_OPTIONS, modelOptionsForProvider, savedClaudeModelDisplay, sentenceCase, type ModelCatalogs } from "./settingsModels";
import { ThreadTitlesPage, threadTitlesSummary } from "./ThreadTitlesPage";
import { CheckForUpdatesButton, UpdatesPage, useDeveloperRuntimeUpdater } from "./UpdatesPage";
import { GitHubPage } from "./GitHubPage";
import { RecentErrorsPanel, RecentPerformancePanel } from "./AdvancedPanels";
import { ProjectList, ProjectSettingsPage } from "./ProjectSettingsPage";

export { useDeveloperRuntimeUpdater } from "./UpdatesPage";

// The usage dashboard (charts, the transcript index) loads on first visit to its page.
const UsagePage = lazy(() => import("../UsagePage"));
const NO_USAGE_LIMITS: UsagePageLimit[] = [];

/**
 * Retired prompt profiles can only be deleted here now. Keep incoming changes
 * and drop only the profiles Settings deleted from its baseline.
 */
function mergeDeletedPromptProfiles(baseline: PromptProfile[], drafts: PromptProfile[], incoming: PromptProfile[]): PromptProfile[] {
  const draftIds = new Set(drafts.map((profile) => profile.id));
  const deleted = new Set(baseline.filter((profile) => !draftIds.has(profile.id)).map((profile) => profile.id));
  return incoming.filter((profile) => !deleted.has(profile.id));
}

/** Typed timeout minutes, or null while the text is not a whole number in range. */
function parseTerminalTimeoutMinutes(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const minutes = Number(trimmed);
  return Number.isSafeInteger(minutes) && minutes > 0 && minutes <= MAX_TERMINAL_TIMEOUT_MINUTES ? minutes : null;
}

/** A typed follow-up limit, or null while the text is not a whole number in range. */
function parseParentFollowUpLimit(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const limit = Number(trimmed);
  return Number.isSafeInteger(limit) && limit > 0 && limit <= MAX_PARENT_FOLLOW_UP_LIMIT ? limit : null;
}

const INTERFACE_SIZE_OPTIONS: AppSelectOption[] = [
  { value: "90", label: "Compact", detail: "90% · fit more on screen" },
  { value: "100", label: "Default", detail: "100% · recommended" },
  { value: "110", label: "Comfortable", detail: "110% · easier to read" },
  { value: "125", label: "Large", detail: "125% · maximum size" },
];

const SERVICE_TIER_OPTIONS: AppSelectOption[] = [
  { value: "", label: "Standard", detail: "Regular processing" },
  { value: "priority", label: "Fast · Priority processing", detail: "Faster replies when supported · may cost more or use limits faster" },
];

const TERMINAL_SCROLLBACK_OPTIONS: AppSelectOption[] = [
  { value: "25000", label: "25k characters", detail: "Lightest on memory" },
  { value: "100000", label: "100k characters", detail: "Recommended" },
  { value: "500000", label: "500k characters", detail: "Keeps long build logs" },
];

const USAGE_TABS: { value: UsageTab; label: string }[] = [
  { value: "spending", label: "Spending" },
  { value: "limits", label: "Limits" },
  { value: "prices", label: "Prices" },
];

/** An ordinary account read reports Codex's local sign-in, not service health. */
const OPENAI_SIGNED_IN_NOTE = "Connected through the Codex CLI on this device. OpenAI’s service status isn’t checked.";

type AccountStatus = { tone: StatusTone; text: string };

/** One status vocabulary for every account (05 P6): Connected, Needs sign-in,
 * Needs a model, Can’t verify, Not set up, plus the two transient states. */
function accountStatus(check: string | undefined, connected: boolean, available: boolean): AccountStatus {
  if (check === "Checking connection…") return { tone: "busy", text: "Checking…" };
  if (check === "Waiting for sign-in…") return { tone: "busy", text: "Signing in…" };
  if (check && check !== "Needs sign-in") return { tone: "attention", text: "Can’t verify" };
  return connected ? { tone: "ok", text: "Connected" } : available ? { tone: "attention", text: "Needs sign-in" } : { tone: "unknown", text: "Not set up" };
}

const ACCOUNT_PROVIDERS = new Set<string>(["openai", "claude", "cursor", "openrouter", "lmstudio", "openai_custom"]);

/** Sub-page titles that aren't a provider or project name. */
const SUB_TITLES: Record<string, { title: string; detail: string }> = {
  "general/titles": { title: "Automatic thread titles", detail: "Name each new thread from your first message." },
  "appearance/theme-tools": { title: "Models can change themes", detail: "What models may do with themes in your chats." },
  "agents/crews": { title: "Crews", detail: "Named sets of sub-agents you pick from in the composer." },
  "agents/openrouter": { title: "OpenRouter models", detail: "The OpenRouter models sub-agents may use, billed to your key." },
  "agents/guidance": { title: "Model guidance", detail: "Notes that help parent agents choose a model for a sub-agent." },
  "agents/limits": { title: "Per-project limits", detail: "The sub-agent switch for older threads, and limits for single projects." },
  "agents/custom": { title: "Custom agents", detail: "Specialists with their own instructions." },
  "workflows/schedules": { title: "Schedules", detail: "Recurring prompts and automatic workflows." },
};

export type SettingsSurfaceProps = {
  open: boolean;
  initialSection: SettingsOpenTarget;
  /** Changes on every `openSettings` call, so a link followed while Settings
   *  is already open still moves it to its page (and Usage tab). */
  sectionRequest?: number;
  initialDraft?: OnboardingSettingsDraft;
  appUpdater: AppUpdater;
  developerRuntimeUpdater?: DeveloperRuntimeUpdater;
  settings: AppSettings;
  account: Account | null;
  accountChecks?: Partial<Record<Provider, string>>;
  /** Passive connection check whenever Models & accounts becomes visible. */
  onRefreshAccounts?: () => Promise<void>;
  runtimeStatus: CodexRuntimeStatus | null;
  claudeStatus?: ClaudeRuntimeStatus | null;
  openAiLoginStarting?: boolean;
  claudeLoginStarting?: boolean;
  cursorStatus?: CursorRuntimeStatus | null;
  cursorLoginStarting?: boolean;
  openRouterReady: boolean;
  lmStudioReady?: boolean;
  lmStudioTokenStored?: boolean;
  lmStudioModels?: LMStudioModel[];
  lmStudioModelsError?: string;
  openAiCustom?: OpenAiCustomConnection;
  runtimeModels?: RuntimeModel[];
  openRouterModels?: OpenRouterModel[];
  cursorModels?: CursorModel[];
  /** Live Claude Code catalog; empty falls back to the labelled built-ins. */
  claudeModels?: ClaudeModel[];
  /** Live catalog load/failure state for new managed sub-agent defaults. */
  subAgentModelUnavailable?: ChildAgentModelCatalogs["unavailableProviders"];
  /** Starred models, shared with the composer and sub-agent pickers. */
  modelFavorites?: ModelFavorites;
  onToggleModelFavorite?: (provider: Provider, model: string) => void;
  /** Resolves an OpenRouter slug typed into the app-native model search. */
  onDiscoverOpenRouterModels?: (query: string) => void;
  /** Which providers a cross-provider child could be started on right now. */
  childAgentReadiness: ChildAgentReadiness;
  /** Live workflow-change lock; a V2 switch waits while it is set. */
  managedSubagentV2LockedReason?: string;
  githubStatus: GitHubAccountStatus | null;
  githubBusy?: boolean;
  githubLoginPending?: boolean;
  githubSignInError?: string;
  onRefreshAvailableModels?: () => Promise<void>;
  /** Plan limits and balances for the Usage page, read while it is shown. */
  usageLimits?: UsagePageLimit[];
  onRefreshUsageLimits?: () => void;
  onRetryOpenRouterCredits?: () => void;
  onRefreshUsagePricing?: () => Promise<void>;
  openRouterPricingError?: string;
  /** Whether Settings is open on Usage, so the app reads its limits. */
  onUsageShownChange?: (shown: boolean) => void;
  onClose: () => void;
  onSave: (settings: AppSettings) => void;
  /** Reject a stale workflow draft before persisting any settings sections. */
  onBeforeSave?: (settings: AppSettings) => boolean;
  onThemePreview: (theme: ThemeId) => void;
  onEffortSliderPreview: (style: EffortSliderStyle) => void;
  onChatFontPreview: (font: ChatFont) => void;
  /** "Design a theme with AI": Settings has saved and should close; App opens the chat. */
  onDesignTheme?: (choice: ThemeDesignerChoice) => void;
  /** A custom theme was deleted here; App offers Undo. */
  onCustomThemeDeleted?: (deleted: DeletedCustomTheme & { projectIds: string[] }) => void;
  onModelAccessChange: (key: "customThemeTools" | "customThemeScreenshots" | "projectControlTools", enabled: boolean) => void;
  /** Interface size applies at once, like the other appearance choices. */
  onUiScalePreview?: (scale: number) => void;
  onSignIn: () => Promise<void>;
  /** Signs the ChatGPT account out; defaults to a bare `account/logout`. */
  onSignOut?: () => Promise<void>;
  /** Renews the ChatGPT session, unlike the read made on each page visit. */
  onOpenAiRefresh?: () => Promise<unknown>;
  onClaudeSignIn?: () => Promise<void>;
  onClaudeRefresh?: () => Promise<ClaudeRuntimeStatus | null>;
  /** Codex's sign-in changed between ChatGPT and an OpenAI API key. */
  onOpenAiBillingChanged?: () => Promise<void>;
  /** Claude's billing choice or Anthropic API key changed. */
  onClaudeBillingChanged?: () => Promise<unknown>;
  onCursorSignIn?: () => Promise<void>;
  onCursorRefresh?: () => Promise<CursorRuntimeStatus | null>;
  onRuntimeRequired: () => void;
  onWorkspaceTools: () => void;
  onOpenRouterChange: (ready: boolean) => void;
  onLMStudioRefresh?: (baseUrl: string) => Promise<LMStudioModel[]>;
  onLMStudioTokenChange?: (stored: boolean) => void;
  onGitHubSignIn: () => Promise<void>;
  onGitHubRefresh: () => Promise<void>;
  onGitHubClone: (url: string, parentFolder: string) => Promise<boolean>;
  onError: (error: string | null) => void;
  profiles: PromptProfile[];
  globalInstructionFiles?: InstructionFileDescriptor[];
  globalInstructionDiscoveryBusy?: boolean;
  globalInstructionDiscoveryError?: string;
  onRefreshGlobalInstructionFiles?: () => Promise<void> | void;
  onGlobalInstructionFileSaved?: (file: InstructionFileDescriptor) => void;
  agents: CustomAgentProfile[];
  actions: ProjectAction[];
  schedules: ScheduledTask[];
  workflows: WorkflowDefinition[];
  workflowRuns: WorkflowRunRecord[];
  projects: Project[];
  activeProjectId?: string | null;
  skillsFolder: string;
  skills: LocalSkill[];
  onAnalyzeSkillDependencies?: (message: string, systemPrompt: string) => Promise<SkillDependencyReport>;
  onAnalyzeSkill?: (path: string, content: string) => Promise<SkillDependencyReport>;
  openSkillRequest?: { path: string; nonce: number } | null;
  onOpenSkillRequestConsumed?: (nonce: number) => void;
  removedSkills: LocalSkill[];
  skillsBusy: boolean;
  skillsError: string;
  officialSkillInstallFailure?: import("../../lib/skills").OfficialSkillInstallFailure | null;
  officialSkillInstallingId?: string;
  mcpServers?: McpView[];
  onMcpChanged?: () => void;
  workspaceToolsAvailable: boolean;
  onProfiles: (value: PromptProfile[]) => void;
  onAgents: (value: CustomAgentProfile[]) => void;
  onActions: (value: ProjectAction[]) => void;
  onSchedules: (value: ScheduledTask[] | ((current: ScheduledTask[]) => ScheduledTask[])) => void;
  onWorkflows: (value: WorkflowDefinition[] | ((current: WorkflowDefinition[]) => WorkflowDefinition[])) => void;
  onRunWorkflow: (workflowId: string, variables?: Record<string, string>, projectId?: string) => Promise<void> | void;
  onStopWorkflow: (workflowId: string) => Promise<boolean> | boolean;
  onProjects: (value: Project[]) => void;
  scheduleRuns?: ScheduleRunRecord[];
  onOpenRun?: (threadId: string) => void;
  onChooseSkillsFolder: () => void;
  onRefreshSkills: (silent?: boolean) => Promise<void> | void;
  /** Report relevant surfaces to the app's single skill watcher. */
  onSkillsWatchChange?: (pollMs: number | null) => void;
  onImportSkills: () => void;
  onCreateSkill: (name: string, instructions: string) => Promise<boolean>;
  onInstallOfficialSkill?: (id: string, folder: string) => Promise<string>;
  onReadSkill: (path: string) => Promise<string>;
  onUpdateSkill: (path: string, content: string, original: string) => Promise<void>;
  onRenameSkill: (path: string, name: string) => boolean;
  onToggleSkill: (path: string) => void;
  onRemoveSkill: (path: string, deleteSource: boolean) => Promise<boolean>;
  onRestoreSkill: (path: string) => Promise<boolean>;
  onOpenOnboarding: () => void;
  /** Closes Settings and opens the keyboard shortcuts sheet. */
  onOpenShortcuts?: () => void;
  /** Closes Settings and opens the command palette with this query (search found nothing here). */
  onSearchEverywhere?: (query: string) => void;
  /** Closes Settings and opens the open project's instructions editor. */
  projectInstructionsTarget?: { name: string; open: () => void; openKnowledge?: () => void };
  onLearnPastConversations?: (scopeKey: string) => Promise<void>;
  onCancelPreferenceLearning?: (scopeKey: string) => void;
  preferenceHistoryProgress?: PreferenceHistoryProgress | null;
  onPreferenceLearningChanged?: (message: string) => void;
};

/**
 * Settings (05 P1): a full-window page in place of the sidebar, stage and
 * Tools. The title row stays; running agents are unaffected. Esc returns
 * exactly where you were.
 *
 * Layout: a navigation column (Back, search, fourteen pages in five groups)
 * beside the page. A page is a title, one line of description and sections
 * of rows (05 P3/P4). Some rows open a sub-page with a breadcrumb.
 *
 * Settings save as you go: each edit is written a moment after it is made
 * (`commitDrafts`). Only input that can't be saved yet (a half-typed number,
 * a project without a model) is held back, shown inline, and asked about on
 * the way out; nothing is ever dropped silently.
 */
/** A dialog, menu or popover that is open on screen (not a hidden, inert one kept mounted). */
function overlayAbove(): boolean {
  return [...document.querySelectorAll<HTMLElement>("[aria-modal='true'], .app-select.open, [role='menu']")]
    .some((element) => !element.closest("[inert], [hidden], [aria-hidden='true']") && element.getClientRects().length > 0);
}

export function SettingsSurface(props: SettingsSurfaceProps) {
  const {
    open, initialSection, sectionRequest = 0, initialDraft, appUpdater, developerRuntimeUpdater: injectedDeveloperRuntimeUpdater, settings, account, accountChecks = {},
    onRefreshAccounts, runtimeStatus, claudeStatus = null, openAiLoginStarting = false, claudeLoginStarting = false, cursorStatus = null,
    cursorLoginStarting = false, openRouterReady, lmStudioReady = false, lmStudioTokenStored = false, lmStudioModels = [], lmStudioModelsError = "",
    openAiCustom, runtimeModels = [], openRouterModels = [], cursorModels = [], claudeModels = [], subAgentModelUnavailable, modelFavorites = {},
    onToggleModelFavorite, onDiscoverOpenRouterModels, childAgentReadiness, managedSubagentV2LockedReason, githubStatus, githubBusy = false,
    githubLoginPending = false, githubSignInError = "", onRefreshAvailableModels, usageLimits = NO_USAGE_LIMITS, onRefreshUsageLimits,
    onRetryOpenRouterCredits, onRefreshUsagePricing, openRouterPricingError, onUsageShownChange, onClose, onSave, onBeforeSave, onThemePreview,
    onEffortSliderPreview, onChatFontPreview, onDesignTheme, onCustomThemeDeleted, onModelAccessChange, onUiScalePreview = () => {}, onSignIn,
    onSignOut = async () => { await rpc("account/logout"); },
    onOpenAiRefresh = async () => {}, onClaudeSignIn = async () => {},
    onClaudeRefresh = async () => ({ available: false, path: null, version: null, loggedIn: false, authMethod: null, email: null, subscriptionType: null, warning: null }),
    onOpenAiBillingChanged = async () => {}, onClaudeBillingChanged, onCursorSignIn = async () => {},
    onCursorRefresh = async () => ({ available: false, path: null, version: null, loggedIn: false, email: null, subscriptionType: null, warning: null }),
    onRuntimeRequired, onWorkspaceTools, onOpenRouterChange, onLMStudioRefresh = async () => [], onLMStudioTokenChange = () => {},
    onGitHubSignIn, onGitHubRefresh, onGitHubClone, onError, profiles, globalInstructionFiles = [], globalInstructionDiscoveryBusy = false,
    globalInstructionDiscoveryError = "", onRefreshGlobalInstructionFiles, onGlobalInstructionFileSaved, agents, actions, schedules, workflows,
    workflowRuns, projects, activeProjectId = null, skillsFolder, skills, onAnalyzeSkill, openSkillRequest, onOpenSkillRequestConsumed,
    removedSkills, skillsBusy, skillsError, officialSkillInstallFailure, officialSkillInstallingId, mcpServers, onMcpChanged,
    workspaceToolsAvailable, onProfiles, onAgents, onActions, onSchedules, onWorkflows, onRunWorkflow, onStopWorkflow, onProjects,
    scheduleRuns = [], onOpenRun, onChooseSkillsFolder, onRefreshSkills, onSkillsWatchChange, onImportSkills, onCreateSkill,
    onInstallOfficialSkill, onReadSkill, onUpdateSkill, onRenameSkill, onToggleSkill, onRemoveSkill, onRestoreSkill, onOpenOnboarding,
    onOpenShortcuts, onSearchEverywhere, projectInstructionsTarget, onLearnPastConversations, onCancelPreferenceLearning,
    preferenceHistoryProgress, onPreferenceLearningChanged,
  } = props;
  const remoteMachineActive = useActiveMachine((state) => state.machine !== LOCAL_MACHINE);
  const localMachine = useRemoteDevices((state) => localMachineLabel(state.snapshot));
  const cursorAccountCheck = accountChecks.cursor || (cursorStatus?.loggedIn && cursorStatus.authVerified === false ? "Connection unverified" : "");
  const managedDeveloperRuntimeUpdater = useDeveloperRuntimeUpdater(onClaudeRefresh, !injectedDeveloperRuntimeUpdater);
  const developerRuntimeUpdater = injectedDeveloperRuntimeUpdater ?? managedDeveloperRuntimeUpdater;
  const [local, setLocal] = useState(settings);

  // ---- Where you are: page, sub-page, Usage tab, search ----
  const initialTarget = resolveSettingsTarget(initialSection);
  const [page, setPage] = useState<SettingsPage>(initialTarget.page);
  const [sub, setSub] = useState<string | null>(initialTarget.sub ?? null);
  const [usageTab, setUsageTab] = useState<UsageTab>(initialTarget.usageTab ?? "spending");
  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;
  const [anchor, setAnchor] = useState<{ id: string; nonce: number } | null>(null);
  // Account sub-pages visited while Settings is open stay mounted (hidden),
  // so a pasted key or an in-flight sign-in survives going back to the list.
  const [mountedAccounts, setMountedAccounts] = useState<Provider[]>([]);
  const openPage = useCallback((next: SettingsPage, nextSub: string | null = null) => {
    setQuery("");
    setPage(next);
    setSub(nextSub);
    if (next === "models" && nextSub && ACCOUNT_PROVIDERS.has(nextSub)) {
      const provider = nextSub as Provider;
      setMountedAccounts((current) => current.includes(provider) ? current : [...current, provider]);
    }
  }, []);
  /** Opens an old pane id (or "pricing") wherever it lives now. */
  const setSettingsSection = useCallback((section: SettingsOpenTarget) => {
    const target = resolveSettingsTarget(section);
    openPage(target.page, target.sub ?? null);
    if (target.usageTab) setUsageTab(target.usageTab);
    if (target.anchor) setAnchor((current) => ({ id: target.anchor!, nonce: (current?.nonce ?? 0) + 1 }));
  }, [openPage]);
  const openAccount = (provider: Provider) => openPage("models", provider);

  const [openAiBilling, setOpenAiBilling] = useState<"subscription" | "apiKey" | null>(null);
  const openAiAuthOperation = useProviderAuthOperation();
  const claudeAuthOperation = useProviderAuthOperation();
  const [localProjects, setLocalProjects] = useState(projects);
  const [localProfiles, setLocalProfiles] = useState(profiles);
  const legacyProjectNames = useMemo(() => localProjects.filter((project) => legacyProjectInstructionBlocks(project.overrides).length > 0).map((project) => project.name), [localProjects]);
  const [policyNotice, setPolicyNotice] = useState("");
  // The open model guidance entry, kept here so leaving its sub-page does not
  // drop it. Only its Save writes `local`.
  const [guidanceDraft, setGuidanceDraft] = useState<SubagentModelGuidanceDraft | null>(null);
  const guidanceAddRef = useRef<(() => void) | null>(null);
  const guidanceDraftChanged = subagentModelGuidanceDraftChanged(guidanceDraft);
  // Minutes as typed. null mirrors the draft; while disabled it keeps the last
  // limit so switching back on restores it.
  const [terminalTimeoutText, setTerminalTimeoutText] = useState<string | null>(null);
  // Same convention for the follow-up limit: while Unlimited, keeps the last limit.
  const [followUpLimitText, setFollowUpLimitText] = useState<string | null>(null);
  const [openAiCustomUrlText, setOpenAiCustomUrlText] = useState<string | null>(null);
  const followUpLimitId = useId();
  const terminalTimeoutId = useId();
  // Set when the app turned down a V2 switch (a run is still preparing); the
  // switch keeps showing the choice until it can be applied or is undone.
  const [v2Held, setV2Held] = useState(false);
  const managedSubagentV2DraftLocked = (Boolean(managedSubagentV2LockedReason) || v2Held)
    && (local.managedSubagentV2 === true) !== (settings.managedSubagentV2 === true);
  const [apiKey, setApiKey] = useState("");
  /** What OpenRouter said about the saved key; null until asked. */
  const [openRouterKeyCheck, setOpenRouterKeyCheck] = useState<OpenRouterKeyCheck | "checking" | null>(null);
  const openRouterCheckSerial = useRef(0);
  const verifyOpenRouterKey = useCallback(() => {
    const serial = ++openRouterCheckSerial.current;
    setOpenRouterKeyCheck("checking");
    void checkOpenRouterKey().then((result) => {
      if (openRouterCheckSerial.current === serial) setOpenRouterKeyCheck(result);
    });
  }, []);
  // Ask once each time Settings opens with a key saved, so a revoked key
  // doesn't keep looking connected.
  useEffect(() => {
    if (!open || !openRouterReady) {
      openRouterCheckSerial.current += 1;
      setOpenRouterKeyCheck(null);
      return;
    }
    verifyOpenRouterKey();
  }, [open, openRouterReady, verifyOpenRouterKey]);
  const openRouterKeyNote = openRouterKeyCheck === "checking" ? "Saved on this device · checking with OpenRouter…"
    : openRouterKeyCheck === "valid" ? "Saved securely on this device · OpenRouter accepted it"
      : openRouterKeyCheck === "invalid" ? "OpenRouter rejected this key. It may be mistyped, revoked or disabled; paste a new one below."
        : openRouterKeyCheck === "unverified" || openRouterKeyCheck === "missing" ? "Saved on this device · couldn’t reach OpenRouter to verify it"
          : "Saved securely on this device";
  const [lmStudioToken, setLmStudioToken] = useState("");
  const [lmStudioConnectionMessage, setLmStudioConnectionMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [harnessDrafts, setHarnessDrafts] = useState<HarnessDrafts>(EMPTY_HARNESS_DRAFTS);
  const performanceOverlay = usePerformanceOverlayEnabled();
  const trayStatus = useTrayStatusEnabled();
  const keepRunningOnClose = useKeepRunningOnClose();
  const instructionRecording = useTurnContextRecordingEnabled();
  const instructionRecordCount = useTurnContextReceiptCount();
  const [instructionRecordBusy, setInstructionRecordBusy] = useState(false);
  const [instructionRecordError, setInstructionRecordError] = useState("");
  const [instructionRecordStatus, setInstructionRecordStatus] = useState("");
  const githubRefreshRequestedRef = useRef(false);
  const refreshAccountsRef = useRef(onRefreshAccounts);
  refreshAccountsRef.current = onRefreshAccounts;
  const settingsEntryRef = useRef<{ open: boolean; page: SettingsPage }>({ open: false, page: initialTarget.page });
  const updatesRef = useRef({ appUpdater, developerRuntimeUpdater });
  updatesRef.current = { appUpdater, developerRuntimeUpdater };

  // The draft's own models, so one just added can be picked before it saves.
  const openAiCustomModels = useMemo(
    () => mergeOpenAiCustomModels(local.openaiCustomModels, (openAiCustom?.models ?? []).filter((model) => !model.added)),
    [local.openaiCustomModels, openAiCustom?.models],
  );
  const modelCatalogs = useMemo<ModelCatalogs>(() => ({
    runtimeModels, claudeModels, cursorModels, openRouterModels, lmStudioModels, openAiCustomModels,
  }), [claudeModels, cursorModels, lmStudioModels, openAiCustomModels, openRouterModels, runtimeModels]);

  const themeDesigner = useMemo(() => {
    const models = (provider: Provider) => modelOptionsForProvider(provider, "", modelCatalogs).filter((option) => option.value);
    const provider = local.themeDesignerProvider ?? local.provider;
    const remembered = local.themeDesignerProvider === provider ? local.themeDesignerModel : undefined;
    const fallback = provider === local.provider ? local.model : "";
    const options = models(provider);
    const model = remembered || fallback || options.find((option) => !option.disabled)?.value || "";
    return {
      providers: PROVIDER_OPTIONS,
      models,
      issue: (next: Provider) => providerSignInIssue(next, childAgentReadiness),
      initial: { provider, model },
    };
  }, [childAgentReadiness, local.model, local.provider, local.themeDesignerModel, local.themeDesignerProvider, modelCatalogs]);

  // Show the same implicit OpenAI default as a fresh thread without turning
  // a catalog refresh or opening Settings into a saved model selection.
  const displayedDefaultModel = local.provider === "openai" && !local.defaultModelExplicit
    && (!local.model || local.model === DEFAULT_OPENAI_MODEL)
    ? latestSolModel(runtimeModels) : local.model;
  const defaultModelOptions = useMemo<AppSelectOption[]>(
    () => modelOptionsForProvider(local.provider, displayedDefaultModel, modelCatalogs),
    [displayedDefaultModel, local.provider, modelCatalogs],
  );
  const defaultModelSelectedDisplay = savedClaudeModelDisplay(local.provider, displayedDefaultModel, modelCatalogs);

  const subAgentModelCatalogs = useMemo<ChildAgentModelCatalogs>(() => ({
    hiddenClaudeModelIds: claudeModels.filter((entry) => isClaudeDefaultModel(entry.id, entry.displayName)).map((entry) => entry.id),
    unavailableProviders: {
      ...(!runtimeModels.length ? { openai: "Load the OpenAI model catalog before adding an OpenAI sub-agent." } : {}),
      ...(!claudeModels.some((entry) => !entry.disabled && !isClaudeDefaultModel(entry.id, entry.displayName))
        ? { claude: "No available Claude models are listed. Refresh the model catalog before adding a Claude sub-agent." } : {}),
      ...subAgentModelUnavailable,
    },
    openai: runtimeModels.length ? openAiModelOptions(runtimeModels).map((entry) => ({ id: entry.id, label: entry.name, detail: entry.tagline })) : [],
    claude: visibleClaudeModels(claudeModels.filter((entry) => !entry.disabled)).map((entry) => ({
      id: entry.id, label: entry.displayName, detail: entry.description || entry.resolvedModel, keywords: entry.resolvedModel, resolvedModel: entry.resolvedModel,
    })),
    ...(cursorModels.length ? { cursor: cursorModels.map((entry) => ({ id: entry.id, label: entry.name || entry.id, detail: entry.id })) } : {}),
    openrouter: openRouterModels.map((entry) => ({ id: entry.id, label: entry.name || entry.id, detail: entry.id, keywords: entry.description })),
    lmstudio: lmStudioModels.map((entry) => ({ id: entry.id, label: entry.displayName || entry.id, detail: `${entry.publisher}${entry.trainedForToolUse ? " · tool use" : ""}` })),
    openai_custom: openAiCustomModels.map((entry) => ({ id: entry.id, label: entry.id, detail: openAiCustomModelDetail(entry), added: entry.added })),
  }), [claudeModels, cursorModels, lmStudioModels, openAiCustomModels, openRouterModels, runtimeModels, subAgentModelUnavailable]);

  // Learning's automatic default must use the live catalog, never the picker fallback.
  const learningModelCatalogs = useMemo(() => ({
    ...subAgentModelCatalogs,
    openai: runtimeModels.map((entry) => ({ id: entry.model || entry.id, label: entry.displayName || entry.model, detail: entry.description || entry.model })),
  }), [runtimeModels, subAgentModelCatalogs]);

  const defaultModelHelp = local.provider === "openrouter" ? "Search the live OpenRouter catalog."
    : local.provider === "lmstudio" ? "Models reported by your LM Studio server."
      : local.provider === "openai_custom" ? "Models you added, plus the ones the gateway lists. Billed to your API key."
        : local.provider === "claude" ? "Live catalog from your Claude Code CLI."
          : local.provider === "cursor" ? "Live catalog for your Cursor subscription."
            : "Availability follows your OpenAI account.";
  const developerUpdateAvailable = Boolean(developerRuntimeUpdater.status?.claude.updateAvailable || developerRuntimeUpdater.status?.codex.updateAvailable);
  const anyUpdateAvailable = appUpdater.phase === "available" || developerUpdateAvailable;

  // Settings saved before the timeout existed read as the five-minute default.
  const terminalTimeoutMinutes = sanitizeTerminalTimeoutMinutes(local.terminalTimeoutMinutes);
  const terminalTimeoutEnabled = terminalTimeoutMinutes > 0;
  const terminalTimeoutTyped = terminalTimeoutEnabled && terminalTimeoutText !== null
    ? parseTerminalTimeoutMinutes(terminalTimeoutText) : terminalTimeoutMinutes;
  // Invalid text never reaches the draft, so it is held back instead of being
  // silently replaced by the previous limit or read as "disabled".
  const terminalTimeoutInvalid = terminalTimeoutTyped === null;
  // Null is Unlimited. Missing or malformed saved values read as the default.
  const followUpLimit = sanitizeParentFollowUpLimit(local.parentFollowUpLimit);
  const followUpLimited = followUpLimit !== null;
  const followUpLimitInvalid = followUpLimited && followUpLimitText !== null && parseParentFollowUpLimit(followUpLimitText) === null;
  // Keep unrelated drafts out of each keystroke's comparison.
  const settingsDraftChanged = useMemo(() => open && local !== settings && JSON.stringify(local) !== JSON.stringify(settings), [open, local, settings]);
  const projectsDraftChanged = useMemo(() => open && localProjects !== projects && JSON.stringify(localProjects) !== JSON.stringify(projects), [open, localProjects, projects]);
  const profilesDraftChanged = useMemo(() => open && localProfiles !== profiles && JSON.stringify(localProfiles) !== JSON.stringify(profiles), [open, localProfiles, profiles]);
  const openAiCustomTypedUrl = openAiCustomUrlText === null ? null : normalizeOpenAiCustomBaseUrl(openAiCustomUrlText);
  const openAiCustomUrlHeld = openAiCustomTypedUrl !== null && (!openAiCustomTypedUrl.ok || openAiCustomTypedUrl.url !== local.openaiCustomBaseUrl);
  const pendingChanges = open && (settingsDraftChanged || projectsDraftChanged || profilesDraftChanged || terminalTimeoutInvalid || followUpLimitInvalid || openAiCustomUrlHeld);
  const activeProjectAppearance = localProjects.find((project) => project.id === activeProjectId)?.overrides?.defaults;
  const activeProjectHasAppearanceOverride = Boolean(activeProjectAppearance?.theme || activeProjectAppearance?.chatFont || activeProjectAppearance?.effortSlider);
  const incompleteProjects = localProjects.filter((project) => project.overrides?.defaults && !project.overrides.defaults.model.trim());
  const heldEdits: { page: SettingsPage; sub?: string; reason: string }[] = [];
  if (terminalTimeoutInvalid) heldEdits.push({ page: "system", reason: "The command time limit in Advanced isn’t a valid number of minutes." });
  if (followUpLimitInvalid) heldEdits.push({ page: "agents", reason: "The automatic follow-up limit in Sub-agents isn’t a valid number." });
  if (openAiCustomUrlHeld) heldEdits.push({ page: "models", sub: "openai_custom", reason: `The new ${OPENAI_CUSTOM_NAME} base URL isn’t saved.` });
  if (incompleteProjects.length) {
    const names = incompleteProjects.map((project) => `“${project.name}”`).join(", ");
    heldEdits.push({ page: "projects", sub: `project:${incompleteProjects[0]!.id}`, reason: `Choose a model for ${names}.` });
  }

  // ---- Saving: everything a person edits is written a moment later ----
  const [savedFlash, setSavedFlash] = useState(0);
  // Snapshot of the props the drafts were seeded from, so external updates
  // while Settings is open can tell "edited here" from "still the original".
  const draftBaselineRef = useRef({ settings, projects, profiles });
  const wasOpenRef = useRef(false);
  const handledSectionRequestRef = useRef(sectionRequest);
  /** The drafts as last written, so the echo of our own save is adopted. */
  const committedRef = useRef<{ local: string; projects: string; profiles: string } | null>(null);
  /** Fingerprint of the last write; an identical payload is never resent. */
  const lastWrittenRef = useRef("");
  const flushOnCloseRef = useRef<(() => void) | null>(null);

  /** Writes every draft that differs from what is stored. A Sub-agents V2
   * switch the app can't apply yet is held back (and reported) while the
   * rest is saved. Never sends the same payload twice. */
  const commitDrafts = (): { heldV2: boolean } => {
    const v2Changed = (local.managedSubagentV2 === true) !== (settings.managedSubagentV2 === true);
    const normalizedSubagents = projectSubagentSettingsFromApp(local);
    let next: AppSettings = {
      ...local,
      customThemeTools: settings.customThemeTools,
      customThemeScreenshots: settings.customThemeScreenshots,
      projectControlTools: settings.projectControlTools,
      childAgents: normalizedSubagents.childAgents,
      childAgentPresets: sanitizeChildAgentPresets(local.childAgentPresets),
      subagentModelGuidance: sanitizeSubagentModelGuidance(local.subagentModelGuidance),
      subagentOpenRouterModels: sanitizeSubagentOpenRouterModels(local.subagentOpenRouterModels),
      subagentMax: normalizedSubagents.maxConcurrent,
      terminalTimeoutMinutes,
      parentFollowUpLimit: followUpLimit,
    };
    let heldV2 = false;
    if (v2Changed && (managedSubagentV2LockedReason || v2Held || onBeforeSave?.(next) === false)) {
      heldV2 = true;
      next = { ...next, managedSubagentV2: settings.managedSubagentV2 };
    }
    if (heldV2 !== v2Held) setV2Held(heldV2);
    let projectsToSave = localProjects;
    if (incompleteProjects.length) {
      const incompleteIds = new Set(incompleteProjects.map((project) => project.id));
      const savedById = new Map(projects.map((project) => [project.id, project]));
      projectsToSave = localProjects.map((project) => {
        if (!incompleteIds.has(project.id)) return project;
        const defaults = savedById.get(project.id)?.overrides?.defaults;
        const overrides = { ...project.overrides };
        if (defaults) overrides.defaults = defaults;
        else delete overrides.defaults;
        return { ...project, overrides: Object.keys(overrides).length ? overrides : undefined };
      });
    }
    const nextProjects = sanitizeProjectDefaultOverrides(sanitizeProjectSubagentOverrides(projectsToSave));
    const nextProfiles = mergeDeletedPromptProfiles(draftBaselineRef.current.profiles, localProfiles, profiles);
    const settingsJson = JSON.stringify(next);
    const projectsJson = JSON.stringify(nextProjects);
    const profilesJson = JSON.stringify(nextProfiles);
    const fingerprint = `${settingsJson}\u0000${projectsJson}\u0000${profilesJson}`;
    // Held-back projects aren't "committed", so a later external change can't
    // be mistaken for the echo of our own write and replace them.
    committedRef.current = { local: JSON.stringify(local), projects: incompleteProjects.length ? "" : JSON.stringify(localProjects), profiles: JSON.stringify(localProfiles) };
    if (fingerprint === lastWrittenRef.current) return { heldV2 };
    lastWrittenRef.current = fingerprint;
    let wrote = false;
    if (projectsJson !== JSON.stringify(projects)) { onProjects(nextProjects); wrote = true; }
    if (profilesJson !== JSON.stringify(profiles)) { onProfiles(nextProfiles); wrote = true; }
    if (settingsJson !== JSON.stringify(settings)) { onSave(next); wrote = true; }
    if (wrote) setSavedFlash(Date.now());
    return { heldV2 };
  };
  const commitDraftsRef = useRef(commitDrafts);
  commitDraftsRef.current = commitDrafts;
  if (open) flushOnCloseRef.current = pendingChanges ? () => commitDraftsRef.current() : null;
  // Toggles and choices settle almost at once; typing waits for a pause.
  useEffect(() => {
    if (!open || !pendingChanges) return;
    const timer = window.setTimeout(() => commitDraftsRef.current(), 450);
    return () => window.clearTimeout(timer);
  }, [open, pendingChanges, local, localProjects, localProfiles, managedSubagentV2LockedReason]);
  // A lifted lock lets a waiting V2 switch be tried again.
  useEffect(() => { if (!managedSubagentV2LockedReason) setV2Held(false); }, [managedSubagentV2LockedReason]);
  useEffect(() => {
    if (!savedFlash) return;
    const timer = window.setTimeout(() => setSavedFlash(0), 1_800);
    return () => window.clearTimeout(timer);
  }, [savedFlash]);

  /** Saves what can be saved, then asks before anything is left behind.
   * Resolves false when the person chose to keep editing. */
  const settleBeforeLeaving = async (): Promise<boolean> => {
    if (guidanceDraftChanged) {
      if (!await confirmDialog("Discard your model guidance note?\n\nYou started a note in Sub-agents but haven’t added it.", { confirmLabel: "Discard note", cancelLabel: "Keep editing", tone: "danger" })) {
        openPage("agents", "guidance");
        return false;
      }
    }
    if (pendingChanges) {
      const { heldV2 } = commitDraftsRef.current();
      if (heldV2 && !await confirmDialog(`Leave without switching Sub-agents V2 ${local.managedSubagentV2 === true ? "on" : "off"}?\n\nIt can’t change right now${managedSubagentV2LockedReason ? `: ${managedSubagentV2LockedReason}` : "."}`, { confirmLabel: "Leave without switching", cancelLabel: "Keep editing" })) {
        openPage("agents");
        return false;
      }
    }
    if (pendingChanges && heldEdits.length) {
      const label = heldEdits.length === 1 ? "change" : "changes";
      const details = heldEdits.map(({ reason }) => reason).join("\n");
      if (!await confirmDialog(`Leave Settings without these edits?\n\n${details}`, { confirmLabel: `Discard ${label}`, cancelLabel: "Keep editing", tone: "danger" })) {
        openPage(heldEdits[0]!.page, heldEdits[0]!.sub ?? null);
        return false;
      }
    }
    return true;
  };
  const requestClose = async () => {
    if (!await settleBeforeLeaving()) return;
    onClose();
  };
  const leaveThen = (action: () => void) => async () => { if (await settleBeforeLeaving()) action(); };
  const openWorkspaceTools = leaveThen(onWorkspaceTools);
  const openRun = onOpenRun ? async (threadId: string) => { if (await settleBeforeLeaving()) onOpenRun(threadId); } : undefined;
  const requestOnboarding = leaveThen(onOpenOnboarding);
  const requestShortcuts = onOpenShortcuts ? leaveThen(onOpenShortcuts) : undefined;
  const requestDesignTheme = async (choice: ThemeDesignerChoice) => {
    if (!onDesignTheme || !await settleBeforeLeaving()) return;
    onDesignTheme(choice);
  };

  useEffect(() => {
    if (!open) {
      // Closed from outside Settings (a workflow run, Tools, the welcome):
      // write what was still waiting for its autosave.
      if (wasOpenRef.current) flushOnCloseRef.current?.();
      flushOnCloseRef.current = null;
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      handledSectionRequestRef.current = sectionRequest;
      committedRef.current = null;
      lastWrittenRef.current = "";
      setV2Held(false);
      // Seed drafts only on the closed→open transition: reseeding on every
      // prop change wiped in-progress edits.
      wasOpenRef.current = true;
      draftBaselineRef.current = { settings, projects, profiles };
      // The welcome only opens things: the saved settings stay the draft, so
      // entering and leaving without an explicit action writes nothing.
      const handoff = onboardingHandoff(settings, initialDraft);
      const seeded = handoff.local;
      setLocal(seeded);
      setOpenAiBilling(null);
      setLocalProjects(projects);
      setLocalProfiles(profiles);
      setPolicyNotice("");
      setGuidanceDraft(null);
      setTerminalTimeoutText(null);
      setFollowUpLimitText(null);
      setOpenAiCustomUrlText(null);
      setMountedAccounts([]);
      const activeDefaults = projects.find((project) => project.id === activeProjectId)?.overrides?.defaults;
      onThemePreview(activeDefaults?.theme ?? seeded.theme);
      onEffortSliderPreview(activeDefaults?.effortSlider ?? seeded.effortSlider);
      onChatFontPreview(activeDefaults?.chatFont ?? seeded.chatFont);
      onUiScalePreview(settings.uiScale ?? 100);
      setSettingsSection(initialSection);
      if (handoff.accountExpanded) openAccount(handoff.accountProvider);
      return;
    }
    const baseline = draftBaselineRef.current;
    if (settings !== baseline.settings) {
      // Accept the normalized result of our own save and keep any waiting
      // Sub-agents V2 edit. External changes are merged into other drafts.
      const localJson = JSON.stringify(local);
      if (committedRef.current && localJson === committedRef.current.local) {
        setLocal((local.managedSubagentV2 === true) !== (settings.managedSubagentV2 === true) ? { ...settings, managedSubagentV2: local.managedSubagentV2 } : settings);
      } else if (terminalTimeoutTyped === terminalTimeoutMinutes && !followUpLimitInvalid && localJson === JSON.stringify(baseline.settings)) {
        setLocal(settings);
        setTerminalTimeoutText(null);
        setFollowUpLimitText(null);
      } else {
        // Keep pending edits without reverting newer app-wide settings, such
        // as an emergency theme reset made while an autosave is queued.
        setLocal((current) => rebasePersistedIntent(baseline.settings, current, settings) as AppSettings);
      }
    }
    if (projects !== baseline.projects) {
      const baselineById = new Map(baseline.projects.map((project) => [project.id, project]));
      if (committedRef.current && JSON.stringify(localProjects) === committedRef.current.projects) setLocalProjects(projects);
      else setLocalProjects((current) => {
        const draftsById = new Map(current.map((project) => [project.id, project]));
        return projects.map((incoming) => {
          const draft = draftsById.get(incoming.id);
          const base = baselineById.get(incoming.id);
          return draft && base ? rebasePersistedIntent(base, draft, incoming) as Project : incoming;
        });
      });
    }
    if (profiles !== baseline.profiles) {
      if (committedRef.current && JSON.stringify(localProfiles) === committedRef.current.profiles) setLocalProfiles(profiles);
      else setLocalProfiles((current) => mergeDeletedPromptProfiles(baseline.profiles, current, profiles));
    }
    draftBaselineRef.current = { settings, projects, profiles };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId, followUpLimitInvalid, initialDraft, initialSection, lmStudioModels, onChatFontPreview, onEffortSliderPreview, onThemePreview, onUiScalePreview, local, localProfiles, localProjects, open, projects, profiles, settings, terminalTimeoutMinutes, terminalTimeoutTyped]);

  // A link followed while Settings is already open ("View limits" on a toast,
  // the palette) moves it, as it would on opening.
  useEffect(() => {
    if (!open || !wasOpenRef.current || sectionRequest === handledSectionRequestRef.current) return;
    handledSectionRequestRef.current = sectionRequest;
    setSettingsSection(initialSection);
  }, [open, sectionRequest, initialSection, setSettingsSection]);

  // Arriving on a page starts its passive checks: accounts, updates, GitHub.
  useEffect(() => {
    const previous = settingsEntryRef.current;
    let current: SettingsPage = open && !previous.open ? resolveSettingsTarget(initialSection).page : page;
    if (open && !previous.open && current === "general" && updatesRef.current.appUpdater.phase === "available") {
      current = "updates";
      openPage("updates");
    }
    settingsEntryRef.current = { open, page: current };
    if (open && current === "models" && (!previous.open || previous.page !== "models")) {
      const refresh = refreshAccountsRef.current;
      void Promise.resolve().then(() => refresh?.()).catch(() => undefined);
    }
    if (open && current === "updates" && (!previous.open || previous.page !== "updates")) {
      const { appUpdater: app, developerRuntimeUpdater: runtimes } = updatesRef.current;
      // Never disturb an installation just because the page is revisited.
      if (!["downloading", "installing", "restarting"].includes(app.phase)) {
        void Promise.resolve().then(() => app.checkForUpdates()).catch(() => undefined);
      }
      if (!runtimes.updating) void Promise.resolve().then(() => runtimes.checkForUpdates()).catch(() => undefined);
    }
  }, [initialSection, open, page, openPage]);

  useEffect(() => {
    if (!open) { githubRefreshRequestedRef.current = false; return; }
    if (page === "github" && !githubRefreshRequestedRef.current) {
      githubRefreshRequestedRef.current = true;
      void onGitHubRefresh();
    }
  }, [onGitHubRefresh, open, page]);

  useEffect(() => {
    const pollMs = !open || !skillsFolder ? null : page === "skills" ? 2_000 : page === "prompts" ? 5_000 : null;
    onSkillsWatchChange?.(pollMs);
    return () => onSkillsWatchChange?.(null);
  }, [open, page, skillsFolder, onSkillsWatchChange]);

  const usageShown = open && page === "usage";
  useEffect(() => {
    if (!usageShown) return;
    onUsageShownChange?.(true);
    return () => onUsageShownChange?.(false);
  }, [usageShown, onUsageShownChange]);

  // ---- Accounts ----
  const signIn = async () => {
    if (!runtimeStatus?.available) { onRuntimeRequired(); return; }
    if (openAiLoginStarting) return;
    const finish = openAiAuthOperation.begin("signingIn");
    if (!finish) return;
    setBusy(true);
    onError(null);
    try { await onSignIn(); } catch (reason) { onError(friendlyError(reason)); } finally { setBusy(false); finish(); }
  };
  const signOut = async () => {
    if (openAiLoginStarting) return;
    const finish = openAiAuthOperation.begin("signingOut");
    if (!finish) return;
    setBusy(true);
    try { await onSignOut(); } catch (reason) { onError(friendlyError(reason)); } finally { setBusy(false); finish(); }
  };
  const signInClaude = async () => {
    if (claudeLoginStarting) return;
    const finish = claudeAuthOperation.begin("signingIn");
    if (!finish) return;
    try {
      await (claudeStatus?.available ? onClaudeSignIn() : openUrl("https://docs.anthropic.com/en/docs/claude-code/setup"));
    } catch (reason) {
      onError(friendlyError(reason));
    } finally {
      // Sign-in resolves once the browser flow finishes, is cancelled or times out.
      finish();
    }
  };
  // Manual account reads share the provider's operation lock with mutations.
  const [openAiRefreshing, setOpenAiRefreshing] = useState(0);
  const refreshOpenAi = () => {
    if (openAiLoginStarting || openAiAuthOperation.busy) return;
    const finish = openAiAuthOperation.begin("refreshing");
    if (!finish) return;
    setOpenAiRefreshing((count) => count + 1);
    void onOpenAiRefresh().catch(() => undefined).finally(() => { setOpenAiRefreshing((count) => count - 1); finish(); });
  };
  const refreshClaude = async () => {
    if (claudeLoginStarting) return;
    const finish = claudeAuthOperation.begin("refreshing");
    if (!finish) return;
    try { await onClaudeRefresh(); } catch (reason) { onError(friendlyError(reason)); } finally { finish(); }
  };
  const storeKey = async () => {
    if (!apiKey.trim()) return;
    const hadKey = openRouterReady;
    setBusy(true);
    // The previous key's answer no longer describes the saved key.
    openRouterCheckSerial.current += 1;
    setOpenRouterKeyCheck("checking");
    let saved = false;
    try {
      await saveOpenRouterKey(apiKey);
      saved = true;
      setApiKey("");
    } catch (reason) {
      onError(friendlyError(reason));
    } finally {
      setBusy(false);
    }
    // A failed restart can still leave the new key saved (and a failed write
    // the old one). Check whichever key is saved now.
    const present = saved || await hasOpenRouterKey().catch(() => hadKey);
    onOpenRouterChange(present);
    if (present && hadKey) verifyOpenRouterKey();
    else if (!present) setOpenRouterKeyCheck(null);
  };
  const storeLmStudioToken = async (remove = false) => {
    if (!remove && !lmStudioToken.trim()) return;
    setBusy(true);
    setLmStudioConnectionMessage("");
    try {
      await saveLmStudioKey(remove ? "" : lmStudioToken);
      setLmStudioToken("");
      onLMStudioTokenChange(!remove);
      setLmStudioConnectionMessage(remove ? "API token removed." : "API token stored securely.");
      await onLMStudioRefresh(local.lmStudioBaseUrl);
    } catch (reason) {
      onError(friendlyError(reason));
    } finally {
      setBusy(false);
    }
  };
  const testLmStudioConnection = async () => {
    setBusy(true);
    setLmStudioConnectionMessage("");
    try {
      const models = await onLMStudioRefresh(local.lmStudioBaseUrl);
      setLmStudioConnectionMessage(models.length
        ? `Connected · ${models.length} model${models.length === 1 ? "" : "s"} available.`
        : "No models were returned. Load a model or turn on Just-in-Time loading in LM Studio.");
    } catch (reason) {
      setLmStudioConnectionMessage(friendlyError(reason));
    } finally {
      setBusy(false);
    }
  };

  const previewTheme = (theme: ThemeId) => { setLocal((current) => ({ ...current, theme })); onThemePreview(theme); };
  const previewEffortSlider = (style: EffortSliderStyle) => { setLocal((current) => ({ ...current, effortSlider: style })); onEffortSliderPreview(style); };
  const previewChatFont = (chatFont: ChatFont) => { setLocal((current) => ({ ...current, chatFont })); onChatFontPreview(chatFont); };
  const previewUiScale = (uiScale: number) => { setLocal((current) => ({ ...current, uiScale })); onUiScalePreview(uiScale); };

  const exportDiagnosticBundle = async () => {
    try {
      const path = await save({ title: "Export Mythra Code diagnostics", defaultPath: `mythra-code-diagnostics-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: "JSON", extensions: ["json"] }] });
      if (path) await exportDiagnostics(path);
    } catch (reason) { onError(friendlyError(reason)); }
  };

  // ---- Sub-agents ----
  const [agentEditScope, setAgentEditScope] = useState("global");
  const editedAgentProject = localProjects.find((project) => project.id === agentEditScope);
  const appAgentPolicy = projectSubagentSettingsFromApp(local);
  const editedAgentOverride = editedAgentProject?.overrides?.subagents;
  // A project that follows the app's limit shows (and edits from) that limit.
  const editedAgentPolicy = editedAgentOverride
    ? editedAgentOverride.inheritLimit ? { ...editedAgentOverride, maxConcurrent: appAgentPolicy.maxConcurrent } : editedAgentOverride
    : appAgentPolicy;
  // The open project's own limit wins over the app default there, so the
  // always-visible limit says so instead of looking ignored.
  const activeAgentOverrideProject = localProjects.find((project) => project.id === activeProjectId
    && project.overrides?.subagents && !project.overrides.subagents.inheritLimit);
  const projectsWithOwnLimit = localProjects.filter((project) => project.overrides?.subagents && !project.overrides.subagents.inheritLimit).length;
  const updateAgentPolicy = (next: ReturnType<typeof projectSubagentSettingsFromApp>, scopeId: string) => {
    if (scopeId === "global") {
      setLocal((current) => ({ ...current, subagentsEnabled: next.enabled, subagentMax: next.maxConcurrent, childAgents: next.childAgents }));
      return;
    }
    setLocalProjects((current) => current.map((project) => {
      if (project.id !== scopeId) return project;
      const previous = project.overrides?.subagents;
      // Changing only the project's switch keeps it on the app's limit; only
      // a different number gives the project a limit of its own.
      const { inheritLimit: _inherit, ...explicit } = next;
      const inherits = (!previous || previous.inheritLimit === true) && next.maxConcurrent === appAgentPolicy.maxConcurrent;
      return { ...project, overrides: { ...(project.overrides ?? {}), subagents: inherits ? { ...explicit, inheritLimit: true as const } : explicit } };
    }));
  };
  /** Only the project's limit goes back to the app default; its switch stays. */
  const resetProjectAgentLimit = (projectId: string) => {
    const projectName = localProjects.find((project) => project.id === projectId)?.name;
    if (!projectName) return;
    setLocalProjects((current) => current.map((project) => project.id === projectId && project.overrides?.subagents
      ? { ...project, overrides: { ...project.overrides, subagents: { ...project.overrides.subagents, inheritLimit: true as const } } }
      : project));
    setPolicyNotice(`${projectName} now uses the default limit.`);
  };
  const clearProjectAgentPolicy = (projectId: string) => {
    const projectName = localProjects.find((project) => project.id === projectId)?.name;
    if (!projectName) return;
    setLocalProjects((current) => current.map((project) => {
      if (project.id !== projectId || !project.overrides?.subagents) return project;
      const overrides = { ...(project.overrides ?? {}) };
      delete overrides.subagents;
      return { ...project, overrides: Object.keys(overrides).length ? overrides : undefined };
    }));
    setPolicyNotice(`${projectName} now uses the app defaults.`);
  };

  const setFollowUpLimitUnlimited = (unlimited: boolean) => {
    if (unlimited && followUpLimited) {
      // Keep the last valid count in case Limited is selected again.
      setLocal((current) => ({ ...current, parentFollowUpLimit: null }));
      setFollowUpLimitText(String(followUpLimit));
    } else if (!unlimited && !followUpLimited) {
      const restored = followUpLimitText === null ? null : parseParentFollowUpLimit(followUpLimitText);
      setLocal((current) => ({ ...current, parentFollowUpLimit: restored ?? DEFAULT_PARENT_FOLLOW_UP_LIMIT }));
      setFollowUpLimitText(null);
    }
  };
  const editFollowUpLimit = (text: string) => {
    setFollowUpLimitText(text);
    const limit = parseParentFollowUpLimit(text);
    if (limit !== null && limit !== followUpLimit) setLocal((current) => ({ ...current, parentFollowUpLimit: limit }));
  };
  const setTerminalTimeoutEnabled = (enabled: boolean) => {
    if (enabled) {
      const restored = terminalTimeoutText === null ? null : parseTerminalTimeoutMinutes(terminalTimeoutText);
      setLocal({ ...local, terminalTimeoutMinutes: restored ?? DEFAULT_TERMINAL_TIMEOUT_MINUTES });
      setTerminalTimeoutText(null);
    } else {
      // Remember the last valid limit, not half-typed text.
      setLocal({ ...local, terminalTimeoutMinutes: 0 });
      setTerminalTimeoutText(String(terminalTimeoutMinutes));
    }
  };
  const editTerminalTimeout = (text: string) => {
    setTerminalTimeoutText(text);
    const minutes = parseTerminalTimeoutMinutes(text);
    if (minutes !== null) setLocal({ ...local, terminalTimeoutMinutes: minutes });
  };

  // ---- Surface: focus, keys, scrolling, landing on a row ----
  const surfaceRef = useRef<HTMLDivElement>(null);
  // Full width: the navigation column, then an icon rail below 1000px, then a page picker below 760px.
  useWidthBucket(surfaceRef, [760, 1000]);
  const searchRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [rowFocus, setRowFocus] = useState<(SettingsRowEntry & { nonce: number }) | null>(null);
  /** Spoken once a search result lands on its setting. */
  const [arrival, setArrival] = useState("");
  const goToRow = useCallback((row: SettingsRowEntry) => {
    openPage(row.page, row.sub ?? null);
    if (row.usageTab) setUsageTab(row.usageTab);
    setRowFocus((current) => ({ ...row, nonce: (current?.nonce ?? 0) + 1 }));
  }, [openPage]);

  // Focus moves in on open and back to where it was on close.
  useLayoutEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => {
      if (initialDraft?.row || initialDraft?.account) return;
      navRef.current?.querySelector<HTMLElement>("[aria-current='page']")?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
      const opener = openerRef.current;
      if (opener?.isConnected) requestAnimationFrame(() => opener.focus({ preventScroll: true }));
    };
    // Only the open transition moves focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // A link from elsewhere in the app can name a row to land on.
  const initialRow = initialDraft?.row;
  useEffect(() => {
    if (!open || !initialRow) return;
    const row = SETTINGS_ROWS.find((entry) => entry.id === initialRow);
    if (row) goToRow(row);
  }, [open, initialRow, goToRow]);

  // A new page starts at the top; the compact title follows the scroll.
  useLayoutEffect(() => {
    contentRef.current?.scrollTo?.({ top: 0 });
    setScrolled(false);
  }, [page, sub, searching]);
  useEffect(() => {
    const node = contentRef.current;
    if (!node || !open) return;
    const update = () => setScrolled(node.scrollTop > 56);
    node.addEventListener("scroll", update, { passive: true });
    return () => node.removeEventListener("scroll", update);
  }, [open]);

  // An anchor (an old pane id that is now a section) scrolls its section in.
  useEffect(() => {
    if (!open || !anchor) return;
    const frame = requestAnimationFrame(() => {
      const target = contentRef.current?.querySelector<HTMLElement>(`#${CSS.escape(anchor.id)}`);
      if (!target) return;
      target.scrollIntoView?.({ block: "start" });
      target.querySelector<HTMLElement>(".set-group-title, h4")?.focus?.({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, anchor, page]);

  // Bring the named row into view, mark it briefly and put focus on its control.
  useEffect(() => {
    if (!open || !rowFocus || page !== rowFocus.page || (rowFocus.sub ?? null) !== sub) return;
    let frame = 0;
    let attempts = 0;
    let marked: HTMLElement | null = null;
    let timer: number | undefined;
    const find = () => {
      const content = contentRef.current;
      const label = rowFocus.label.toLowerCase();
      const byId = content?.querySelector<HTMLElement>(`[data-settings-row="${rowFocus.id}"]`);
      const match = byId ?? (content && [...content.querySelectorAll<HTMLElement>("h3, h4, .set-row strong")]
        .find((element) => element.textContent?.trim().toLowerCase() === label));
      if (!match) {
        if (++attempts < 30) { frame = requestAnimationFrame(find); return; }
        // A sub-page lands on its heading.
        content?.closest(".settings-page")?.querySelector<HTMLElement>(".settings-page-title")?.focus({ preventScroll: true });
        return;
      }
      marked = byId ? match : match.closest<HTMLElement>(".set-row, .set-group") ?? match;
      marked.scrollIntoView?.({ block: "center" });
      marked.classList.add("settings-row-highlight");
      const control = marked.querySelector<HTMLElement>("[data-settings-focus]:not(:disabled)")
        ?? (marked.matches("button") ? marked : null)
        ?? marked.querySelector<HTMLElement>("input:not([type='hidden']):not(:disabled), textarea:not(:disabled), [role='switch'], button:not(:disabled), [tabindex='0']");
      if (control) control.focus({ preventScroll: true });
      else {
        if (marked.tabIndex < 0 && !marked.hasAttribute("tabindex")) marked.tabIndex = -1;
        marked.focus({ preventScroll: true });
      }
      setArrival(`${rowFocus.label}, in ${SETTINGS_PAGES.get(rowFocus.page)?.label ?? "Settings"}`);
      timer = window.setTimeout(() => marked?.classList.remove("settings-row-highlight"), 1_600);
    };
    frame = requestAnimationFrame(find);
    return () => {
      cancelAnimationFrame(frame);
      if (timer !== undefined) window.clearTimeout(timer);
      marked?.classList.remove("settings-row-highlight");
    };
  }, [open, rowFocus, page, sub]);

  // Esc: clear the search, then leave a sub-page, then leave Settings.
  // ⌘F or "/" finds a setting; ⌘[ goes back a level.
  const keyStateRef = useRef({ searching, sub, requestClose });
  keyStateRef.current = { searching, sub, requestClose };
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      // A dialog, menu or popover above Settings handles its own keys.
      if (overlayAbove()) return;
      const surface = surfaceRef.current;
      const target = event.target as HTMLElement | null;
      if (!surface || (target && target !== document.body && !surface.contains(target))) return;
      const state = keyStateRef.current;
      const mod = event.metaKey || event.ctrlKey;
      const typing = Boolean(target?.closest("input, textarea, select, [contenteditable='true']"));
      if (event.key === "Escape") {
        event.preventDefault();
        if (state.searching) { setQuery(""); searchRef.current?.focus(); return; }
        if (state.sub) { setSub(null); return; }
        void state.requestClose();
        return;
      }
      if ((mod && event.key.toLowerCase() === "f" && !event.shiftKey && !event.altKey) || (event.key === "/" && !typing && !mod)) {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (mod && event.key === "[" && state.sub) {
        event.preventDefault();
        setSub(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  // Leaving a sub-page returns focus to the row that opened it.
  const subOpenerRef = useRef<string | null>(null);
  const previousSubRef = useRef<string | null>(sub);
  useEffect(() => {
    const previous = previousSubRef.current;
    previousSubRef.current = sub;
    if (sub) {
      requestAnimationFrame(() => contentRef.current?.closest(".settings-page")?.querySelector<HTMLElement>(".settings-page-title")?.focus({ preventScroll: true }));
      return;
    }
    if (!previous) return;
    const id = subOpenerRef.current;
    requestAnimationFrame(() => {
      const row = id ? contentRef.current?.querySelector<HTMLElement>(`[data-settings-row="${CSS.escape(id)}"]`) : null;
      row?.focus({ preventScroll: false });
    });
  }, [sub]);
  const openSub = (next: string, fromRow?: string) => {
    subOpenerRef.current = fromRow ?? null;
    if (page === "models" && ACCOUNT_PROVIDERS.has(next)) {
      setMountedAccounts((current) => current.includes(next as Provider) ? current : [...current, next as Provider]);
    }
    setSub(next);
  };

  const scrollableNumberInputRef = useCallback((input: HTMLInputElement | null) => {
    if (!input) return;
    const onWheel = (event: WheelEvent) => {
      const pane = input.closest<HTMLElement>(".settings-scroll");
      if (!pane || input.ownerDocument.activeElement !== input || event.ctrlKey) return;
      // Chromium steps a focused number input on wheel. Keep the edit and
      // scroll the page as an ordinary wheel would.
      event.preventDefault();
      const lineHeight = Number.parseFloat(getComputedStyle(pane).lineHeight) || 16;
      const xScale = event.deltaMode === 1 ? lineHeight : event.deltaMode === 2 ? pane.clientWidth : 1;
      const yScale = event.deltaMode === 1 ? lineHeight : event.deltaMode === 2 ? pane.clientHeight : 1;
      pane.scrollBy({ left: event.deltaX * xScale, top: event.deltaY * yScale, behavior: "instant" });
    };
    input.addEventListener("wheel", onWheel, { passive: false });
    return () => input.removeEventListener("wheel", onWheel);
  }, []);

  // ---- Accounts: one row per provider; each opens its own sub-page ----
  const openAiConnected = codexAccountReady(account);
  // The server answered but has nothing loaded: connected, just empty.
  const lmStudioNoModels = !lmStudioReady && /did not report any models/i.test(lmStudioModelsError);
  const providerLogo = (provider: Provider): ReactNode => {
    switch (provider) {
      case "openai": return <span className="provider-logo openai">{local.openAiLogo === "codex" ? <CodexLogo size={16} /> : <OpenAILogo size={15} />}</span>;
      case "claude": return <span className={`provider-logo claude${local.claudeLogo === "anthropic" ? " anthropic-mark" : ""}`}>{local.claudeLogo === "anthropic" ? <AnthropicLogo size={15} /> : <ClaudeLogo size={16} />}</span>;
      case "cursor": return <span className={`provider-logo cursor${local.cursorLogo === "app-dark" ? " app-dark" : ""}`}>{local.cursorLogo === "app-dark" ? <CursorDarkAppIcon size={20} /> : <CursorLogo size={15} />}</span>;
      case "openrouter": return <span className="provider-logo openrouter"><OpenRouterLogo size={16} /></span>;
      case "lmstudio": return <span className="provider-logo lmstudio"><LmStudioLogo size={16} /></span>;
      default: return <span className="provider-logo openai_custom"><ExperientialLogo size={15} /></span>;
    }
  };
  const accountRows: Array<{ id: Provider; name: string; detail: string; status: AccountStatus; title?: string }> = [
    {
      id: "openai",
      name: "OpenAI",
      detail: account?.type === "chatgpt" && account.email ? account.email : account?.type === "apiKey" ? "API key" : "ChatGPT plan or API key",
      status: accountStatus(accountChecks.openai, openAiConnected, Boolean(runtimeStatus?.available)),
      title: accountChecks.openai || (openAiConnected ? OPENAI_SIGNED_IN_NOTE : undefined),
    },
    {
      id: "claude",
      name: "Claude",
      detail: claudeStatus?.loggedIn && claudeStatus.email ? claudeStatus.email : claudeUsesApiKey(claudeStatus) ? "API key" : "Claude plan or API key",
      status: claudeUsesApiKey(claudeStatus) && !claudeStatus?.loggedIn && !accountChecks.claude
        ? { tone: "attention", text: "Needs a key" }
        : accountStatus(accountChecks.claude, Boolean(claudeStatus?.loggedIn), Boolean(claudeStatus?.available)),
      title: accountChecks.claude,
    },
    {
      id: "cursor",
      name: "Cursor",
      detail: cursorStatus?.loggedIn && cursorStatus.email ? cursorStatus.email : "Cursor subscription",
      status: accountStatus(cursorAccountCheck, Boolean(cursorStatus?.loggedIn), Boolean(cursorStatus?.available)),
      title: cursorAccountCheck,
    },
    {
      id: "openrouter",
      name: "OpenRouter",
      detail: "Pay-as-you-go API key",
      status: !openRouterReady ? { tone: "unknown", text: "Not set up" }
        : openRouterKeyCheck === "checking" ? { tone: "busy", text: "Checking…" }
          : openRouterKeyCheck === "invalid" ? { tone: "error", text: "Key rejected" }
            : openRouterKeyCheck === "unverified" || openRouterKeyCheck === "missing" ? { tone: "attention", text: "Can’t verify" }
              : { tone: "ok", text: "Connected" },
      title: openRouterReady ? openRouterKeyNote : undefined,
    },
    {
      id: "lmstudio",
      name: "LM Studio",
      detail: lmStudioReady ? `${lmStudioModels.length} local model${lmStudioModels.length === 1 ? "" : "s"}` : lmStudioNoModels ? "Server running, no model loaded" : "Local models on this computer",
      // A reachable server with nothing loaded can't run a turn yet.
      status: lmStudioReady ? { tone: "ok", text: "Connected" } : lmStudioNoModels ? { tone: "attention", text: "Needs a model" } : { tone: "unknown", text: "Not set up" },
    },
    ...(openAiCustom ? [{
      id: "openai_custom" as const,
      name: OPENAI_CUSTOM_NAME,
      detail: "Model gateway · billed to your API key",
      status: (openAiCustom.ready ? { tone: "ok", text: "Connected" } : openAiCustom.keyStored ? { tone: "attention", text: "Needs a base URL" } : { tone: "unknown", text: "Not set up" }) as AccountStatus,
    }] : []),
  ];
  const accountAttention = accountRows.some((row) => row.id === local.provider && (row.status.tone === "attention" || row.status.tone === "error"));

  /** One account's sub-page: who is connected and how, then whether new threads use it. */
  const accountPage = (provider: Provider): ReactNode => {
    const row = accountRows.find((entry) => entry.id === provider);
    if (!row) return null;
    const isDefault = local.provider === provider;
    let detail: ReactNode = null;
    if (provider === "openai") {
      detail = <>
        <OpenAiApiKeyPanel visible={open} account={account} runtimeAvailable={Boolean(runtimeStatus?.available)} operation={openAiAuthOperation} disabled={openAiLoginStarting || busy} onChanged={onOpenAiBillingChanged} onBillingRead={setOpenAiBilling} />
        <div className="credential-panel">
          <div>
            <strong>{account?.type === "chatgpt" ? account.email || "ChatGPT account" : openAiBilling === "apiKey" ? "OpenAI API connection" : "OpenAI connection"}</strong>
            <small>{accountChecks.openai === "Checking connection…" ? accountChecks.openai : openAiBilling === "apiKey" && !account ? "Save or connect an API key above" : accountChecks.openai || (account?.type === "chatgpt" ? `${account.planType ? sentenceCase(account.planType) : "ChatGPT"} plan` : account?.type === "apiKey" ? "Billed per token to your OpenAI API account · signed in to Codex" : runtimeStatus?.available ? `Official browser sign-in · ${runtimeStatus.source} detected` : "Codex CLI required")}</small>
          </div>
          <div className="credential-actions">
            {codexAccountReady(account)
              ? <Button size="sm" onClick={() => void signOut()} disabled={busy || openAiLoginStarting || Boolean(openAiAuthOperation.busy)}>Sign out</Button>
              : openAiBilling === "subscription" || !runtimeStatus?.available
                ? <Button size="sm" variant="primary" icon={!runtimeStatus?.available ? Download : undefined} busy={busy || openAiLoginStarting} disabled={Boolean(openAiAuthOperation.busy)} onClick={() => void signIn()}>{runtimeStatus?.available ? "Sign in" : "Set up Codex CLI"}</Button>
                : null}
            {runtimeStatus?.available && <Button size="sm" variant="ghost" icon={RotateCcw} busy={openAiRefreshing > 0} disabled={openAiLoginStarting || Boolean(openAiAuthOperation.busy)} onClick={refreshOpenAi} aria-label="Refresh OpenAI connection">Refresh</Button>}
          </div>
        </div>
      </>;
    } else if (provider === "openrouter") {
      detail = <div className="credential-panel stacked" data-settings-row="openrouter-key">
        <div className="credential-status">
          <div><strong>OpenRouter API key</strong><small>{openRouterReady ? openRouterKeyNote : "No key saved"}</small></div>
          {openRouterReady && openRouterKeyCheck !== "checking" && <Button size="sm" variant="ghost" icon={RotateCcw} onClick={verifyOpenRouterKey}>Check again</Button>}
        </div>
        <div className="key-input-row">
          <input type="password" aria-label="OpenRouter API key" autoComplete="off" spellCheck={false} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="sk-or-v1-…"
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void storeKey(); } }} />
          <Button variant="primary" onClick={() => void storeKey()} disabled={!apiKey.trim() || busy}>Save key</Button>
        </div>
      </div>;
    } else if (provider === "lmstudio") {
      detail = <div className="credential-panel stacked" data-settings-row="lmstudio-server">
        <div className="credential-status">
          <div>
            <strong>LM Studio local server</strong>
            <small>{lmStudioReady ? `${lmStudioModels.length} model${lmStudioModels.length === 1 ? "" : "s"} available` : lmStudioNoModels ? "The server is running but has no models loaded. Load one in LM Studio." : lmStudioModelsError || "Start the server from LM Studio’s Developer tab."}</small>
          </div>
        </div>
        <label className="field-label">
          <span>Server URL</span>
          <input value={local.lmStudioBaseUrl} onChange={(event) => setLocal({ ...local, lmStudioBaseUrl: event.target.value })} placeholder={DEFAULT_LM_STUDIO_BASE_URL} spellCheck={false} />
          <small>Keep the default for a server on this computer.</small>
        </label>
        <div className="key-input-row">
          <input type="password" aria-label="LM Studio API token" autoComplete="off" spellCheck={false} value={lmStudioToken} onChange={(event) => setLmStudioToken(event.target.value)} placeholder={lmStudioTokenStored ? "Token saved securely" : "API token (optional)"} />
          <Button onClick={() => void storeLmStudioToken()} disabled={!lmStudioToken.trim() || busy}>Save token</Button>
          {lmStudioTokenStored && <Button variant="danger" onClick={() => void storeLmStudioToken(true)} disabled={busy}>Remove</Button>}
        </div>
        <div className="credential-status">
          <small>{lmStudioConnectionMessage || "A token is only needed for servers that require one."}</small>
          <Button icon={RotateCcw} busy={busy} onClick={() => void testLmStudioConnection()}>Test connection</Button>
        </div>
      </div>;
    } else if (provider === "openai_custom") {
      detail = openAiCustom && <OpenAiCustomPanel visible={open} connection={openAiCustom} settings={local} urlText={openAiCustomUrlText} onUrlText={setOpenAiCustomUrlText} onChange={setLocal} />;
    } else if (provider === "claude") {
      detail = <>
        <ClaudeBillingPanel visible={open} claudeStatus={claudeStatus} operation={claudeAuthOperation} disabled={claudeLoginStarting} onChanged={onClaudeBillingChanged ?? onClaudeRefresh} />
        <div className="credential-panel">
          <div>
            <strong>{claudeUsesApiKey(claudeStatus) ? "Anthropic API key" : claudeStatus?.loggedIn ? claudeStatus.email || "Claude subscription" : claudeStatus?.billing === "subscription" ? "Claude Code subscription" : "Claude connection"}</strong>
            <small>{accountChecks.claude || (claudeUsesApiKey(claudeStatus)
              ? claudeStatus?.loggedIn ? `Billed per token through ${claudeStatus.version || "Claude Code"}` : claudeStatus?.warning || "Add an Anthropic API key above"
              : claudeStatus?.loggedIn
                ? `${sentenceCase(claudeStatus.subscriptionType || "Claude")} plan · ${claudeStatus.version ? `Claude Code ${claudeStatus.version}` : "Claude Code"}`
                : claudeStatus?.warning || (claudeStatus?.available ? claudeStatus.billing === "subscription" ? "Claude Code detected · sign in to continue" : "Choose how to bill Claude work above" : "Claude Code must be installed first"))}</small>
          </div>
          <div className="credential-actions">
            {claudeStatus?.loggedIn ? null : claudeLoginStarting
              ? <Button size="sm" icon={<PixelWorkingMark size="sm" />} onClick={() => void cancelClaudeLogin().catch(() => undefined)} title="Finish signing in in your browser, or cancel">Cancel sign-in</Button>
              : !claudeStatus?.available || claudeStatus.billing === "subscription"
                ? <Button size="sm" variant="primary" icon={!claudeStatus?.available ? Download : undefined} disabled={Boolean(claudeAuthOperation.busy)} onClick={() => void signInClaude()}>{claudeStatus?.available ? "Sign in" : "Install Claude Code"}</Button>
                : null}
            <Button size="sm" variant="ghost" icon={RotateCcw} busy={claudeAuthOperation.busy === "refreshing"} disabled={claudeLoginStarting || Boolean(claudeAuthOperation.busy)} onClick={() => void refreshClaude()} aria-label="Refresh Claude status">Refresh</Button>
          </div>
        </div>
        {claudeStatus?.loggedIn && claudeStatus.warning && <Banner tone="warning" action={<Button size="sm" onClick={() => openPage("updates")}>Open Updates</Button>}>{claudeStatus.warning}</Banner>}
      </>;
    } else {
      detail = <div className="credential-panel">
        <div>
          <strong>{cursorStatus?.loggedIn ? cursorStatus.email || "Cursor subscription" : "Cursor Agent subscription"}</strong>
          <small>{cursorAccountCheck || (cursorStatus?.loggedIn ? "Connected through Cursor Agent on this device" : cursorStatus?.warning || (cursorStatus?.available ? "Cursor Agent detected · sign in to continue" : "Cursor Agent CLI must be installed first"))}</small>
        </div>
        <div className="credential-actions">
          {(!cursorStatus?.loggedIn || cursorStatus.authVerified === false) && (
            <Button size="sm" variant="primary" icon={!cursorStatus?.available ? Download : undefined} busy={cursorLoginStarting}
              onClick={() => void (cursorStatus?.available ? onCursorSignIn() : openUrl("https://cursor.com/docs/cli/installation"))}>
              {cursorLoginStarting ? "Signing in…" : cursorStatus?.available ? "Sign in" : "Install Cursor Agent"}
            </Button>
          )}
          <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => void onCursorRefresh()} aria-label="Refresh Cursor status">Refresh</Button>
        </div>
      </div>;
    }
    return <>
      <SettingsGroup title="Connection" bare>
        <div className="set-account-detail">{detail}</div>
      </SettingsGroup>
      <SettingsGroup title="New threads">
        {/* Opening an account never edits the defaults; switching is its own action. */}
        {isDefault
          ? <SettingRow label={`New threads use ${row.name}`} description="Change the model in Models & accounts." status={<SettingStatus tone="ok">Default</SettingStatus>} />
          : <SettingRow label={`Use ${row.name} for new threads`} description={`New threads use ${PROVIDER_LABELS[local.provider]} now. Existing threads keep theirs.`}
            control={<Button size="sm" onClick={() => setLocal((current) => settingsWithDefaultProvider(current, provider, lmStudioModels[0]?.id))}>Use as default</Button>} />}
      </SettingsGroup>
    </>;
  };

  // ---- Pages ----
  const general = (): ReactNode => <>
    <SettingsGroup title="Behavior">
      <SettingRow id="general.escape-stops-the-active-run" label="Escape stops the active run" description="Escape still closes menus and dialogs. Text fields keep their own Escape behavior."
        toggle={{ checked: local.escapeStopsRun, onChange: (checked) => setLocal((current) => ({ ...current, escapeStopsRun: checked })) }} />
      <SettingRow id="general.load-web-images" label="Load web images automatically" description="Images from the web show up in chat right away. When off, each one waits for a click, so a website can’t tell when you open a thread."
        toggle={{ checked: local.autoLoadWebImages !== false, onChange: (checked) => setLocal((current) => ({ ...current, autoLoadWebImages: checked })) }} />
      <SettingRow id="general.desktop-notifications" label="Desktop notifications" description="Notify when a background task finishes."
        toggle={{ checked: local.notificationsEnabled, onChange: (checked) => setLocal((current) => ({ ...current, notificationsEnabled: checked })) }} />
      <SettingRow id="general.status-in-the-menu-bar" label="Status in the menu bar" description="Shows thread status in the menu bar or notification area."
        toggle={{ checked: trayStatus, onChange: (checked) => setTrayStatusEnabled(checked) }} />
      {trayStatus && <SettingRow id="general.keep-running" indent label="Keep running when I close the window"
        description="Closing hides the window and keeps your panels open. Use “Run in background” in the command palette to unload the interface while agents and schedules continue."
        toggle={{ checked: keepRunningOnClose, onChange: (checked) => setKeepRunningOnClose(checked) }} />}
    </SettingsGroup>
    <SettingsGroup title="New threads">
      <SettingRow id="general.automatic-thread-titles" label="Automatic thread titles" description="Name each new thread from your first message, with a model you choose."
        value={threadTitlesSummary(local)} onOpen={() => openSub("titles", "general.automatic-thread-titles")} />
    </SettingsGroup>
    <SettingsGroup title="Help">
      <SettingRow id="general.guided-setup" label="Guided setup" description="Connect a provider, then open a project or start a chat."
        control={<Button size="sm" icon={BookOpenCheck} onClick={() => void requestOnboarding()}>Open setup</Button>} />
      {requestShortcuts && <SettingRow id="general.keyboard-shortcuts" label="Keyboard shortcuts" description={<>Every shortcut in one list. Also opens with <kbd className="ui-kbd">{formatShortcut("shortcuts")}</kbd>.</>}
        control={<Button size="sm" icon={Keyboard} onClick={() => void requestShortcuts()}>Show shortcuts</Button>} />}
    </SettingsGroup>
  </>;

  const appearance = (): ReactNode => <>
    {activeProjectHasAppearanceOverride && <Banner tone="info" className="settings-page-banner" action={<Button size="sm" variant="link" onClick={() => activeProjectId && openPage("projects", `project:${activeProjectId}`)}>Edit project</Button>}>
      This project has its own look, so changes here apply to your other projects.
    </Banner>}
    <CustomThemesSettings
      selectedTheme={local.theme}
      onSelectTheme={previewTheme}
      settings={{ themeMotion: local.themeMotion, customThemeTools: settings.customThemeTools }}
      active={open && page === "appearance"}
      designer={themeDesigner}
      onDesign={(choice) => void requestDesignTheme(choice)}
      libraryRequest={initialDraft?.themeLibrary}
      onDeleted={(deleted) => {
        const setting = `custom:${deleted.record.id}`;
        const projectIds = localProjects.filter((project) => project.overrides?.defaults?.theme === setting).map((project) => project.id);
        if (projectIds.length) {
          // Projects that used it follow the app theme again.
          setLocalProjects((current) => current.map((project) => {
            const defaults = project.overrides?.defaults;
            if (!defaults || defaults.theme !== setting) return project;
            const { theme: _removed, ...rest } = defaults;
            return { ...project, overrides: { ...(project.overrides ?? {}), defaults: rest } };
          }));
          if (activeProjectId && projectIds.includes(activeProjectId)) onThemePreview(deleted.wasSelected ? headSpec(deleted.record).base : local.theme);
        }
        onCustomThemeDeleted?.({ ...deleted, projectIds });
      }}
    />
    <SettingsGroup title="Theme behavior">
      <ThemeMotionSettings settings={{ themeMotion: local.themeMotion, themePauseInBackground: local.themePauseInBackground }}
        onSettingsChange={(patch) => setLocal((current) => ({ ...current, ...patch }))} />
      <SettingRow id="appearance.theme-tools" label="Models can change themes" description="Theme tools in chats, and whether models may see previews."
        value={settings.customThemeTools === false ? "Off" : settings.customThemeScreenshots === false ? "On · no previews" : "On"}
        onOpen={() => openSub("theme-tools", "appearance.theme-tools")} />
    </SettingsGroup>
    <SettingsGroup title="Size">
      <SettingRow id="appearance.app-scale" label="App scale" description="Scales the whole app, including chat text."
        control={<AppSelectMenu value={String(local.uiScale ?? 100)} options={INTERFACE_SIZE_OPTIONS} ariaLabel="App scale" portal onChange={(value) => previewUiScale(Number(value))} />} />
    </SettingsGroup>
    <SettingsGroup title="Chat font" bare>
      <SettingsBlock id="appearance.chat-font">
        <ChatFontSettings value={local.chatFont} onChange={previewChatFont} active={open && page === "appearance"} />
      </SettingsBlock>
    </SettingsGroup>
    <SettingsGroup title="Details">
      <SettingRow id="appearance.effort-slider" stack label="Effort slider" description="How the reasoning effort control in the composer looks.">
        <div className="slider-style-grid" role="radiogroup" aria-label="Effort slider" onKeyDown={rovingChoiceKeyDown}>
          {EFFORT_SLIDER_STYLES.map((style) => (
            <button type="button" key={style.id} className={`slider-style-card ${local.effortSlider === style.id ? "selected" : ""}`} title={style.description}
              role="radio" aria-checked={local.effortSlider === style.id} tabIndex={local.effortSlider === style.id ? 0 : -1} onClick={() => previewEffortSlider(style.id)}>
              <span className={`slider-style-preview ${style.id}`} aria-hidden="true"><i className="slider-style-rail" /><i className="slider-style-thumb" /></span>
              <span><strong>{style.name}</strong></span>
              {local.effortSlider === style.id && <Check size={14} aria-hidden="true" />}
            </button>
          ))}
        </div>
      </SettingRow>
      <SettingRow id="appearance.provider-logos" stack label="Provider logos" description="The mark shown beside each thread’s model.">
        <div className="provider-mark-grid">
          {([
            { label: "OpenAI threads", key: "openAiLogo", options: [
              { value: "openai", name: "OpenAI", preview: <span className="provider-logo-preview openai"><OpenAILogo size={18} /></span> },
              { value: "codex", name: "Codex", preview: <span className="provider-logo-preview codex"><CodexLogo size={20} /></span> },
            ] },
            { label: "Claude threads", key: "claudeLogo", options: [
              { value: "claude", name: "Claude", preview: <span className="provider-logo-preview claude"><ClaudeLogo size={18} /></span> },
              { value: "anthropic", name: "Anthropic", preview: <span className="provider-logo-preview anthropic"><AnthropicLogo size={18} /></span> },
            ] },
            { label: "Cursor threads", key: "cursorLogo", options: [
              { value: "cube", name: "Cursor", preview: <span className="provider-logo-preview cursor"><CursorLogo size={19} /></span> },
              { value: "app-dark", name: "Cursor Dark", preview: <span className="provider-logo-preview cursor-app-dark"><CursorDarkAppIcon size={26} /></span> },
            ] },
          ] as const).map((group) => (
            <div className="provider-mark-group" key={group.key}>
              <span>{group.label}</span>
              <div className="provider-logo-options" role="radiogroup" aria-label={group.label} onKeyDown={rovingChoiceKeyDown}>
                {group.options.map((option) => {
                  const selected = local[group.key] === option.value;
                  return <button type="button" key={option.value} className={selected ? "selected" : ""} role="radio" aria-checked={selected} tabIndex={selected ? 0 : -1}
                    onClick={() => setLocal((current) => ({ ...current, [group.key]: option.value }))}>
                    {option.preview}<span><strong>{option.name}</strong></span>{selected && <Check size={14} aria-hidden="true" />}
                  </button>;
                })}
              </div>
            </div>
          ))}
        </div>
      </SettingRow>
    </SettingsGroup>
  </>;

  const models = (): ReactNode => <>
    <SettingsGroup title="Accounts" note="Connect the providers you use. Open one to sign in, add a key or change billing.">
      {accountRows.map((row) => (
        <SettingRow key={row.id} id={`models.account.${row.id}`} className="set-account-row"
          label={<span className="set-account-name">{providerLogo(row.id)}{row.name}{local.provider === row.id && <span className="set-inline-note"> · Default</span>}</span>}
          description={row.detail}
          status={<span title={row.title}><SettingStatus tone={row.status.tone}>{row.status.text}</SettingStatus></span>}
          onOpen={() => openSub(row.id, `models.account.${row.id}`)} />
      ))}
    </SettingsGroup>
    <SettingsGroup title="New threads" note="New threads start with this provider and model. Existing threads keep theirs.">
      <SettingRow id="models.default-provider" label="Provider"
        control={<AppSelectMenu value={local.provider} options={PROVIDER_OPTIONS} ariaLabel="Default provider" portal onChange={(provider) => setLocal((current) => settingsWithDefaultProvider(current, provider as Provider, lmStudioModels[0]?.id))} />} />
      <SettingRow id="models.default-model" label="Model" description={local.provider === "claude" && !claudeModels.length ? undefined : defaultModelHelp}
        control={<AppSelectMenu
          key={local.provider}
          value={displayedDefaultModel}
          options={defaultModelOptions}
          selectedDisplay={defaultModelSelectedDisplay}
          ariaLabel={`Default ${PROVIDER_LABELS[local.provider]} model`}
          placeholder="Choose a model"
          searchable={defaultModelOptions.length > 8 || local.provider === "openrouter" || local.provider === "lmstudio" || local.provider === "cursor" || local.provider === "openai_custom"}
          portal
          favorites={favoriteModels(modelFavorites, local.provider)}
          {...(onToggleModelFavorite ? { onToggleFavorite: (model: string) => onToggleModelFavorite(local.provider, model) } : {})}
          {...(local.provider === "openrouter" && onDiscoverOpenRouterModels ? { onSearch: onDiscoverOpenRouterModels } : {})}
          emptyMessage={local.provider === "lmstudio" ? "Connect LM Studio and refresh its catalog first." : local.provider === "openai_custom" ? OPENAI_CUSTOM_NO_MODELS : "No models are available for this provider right now."}
          onChange={(model) => setLocal((current) => ({ ...current, model, defaultModelExplicit: true }))}
        />} />
      {local.provider === "claude" && !claudeModels.length && <div className="set-row-message is-attention" role="status">
        <span>Showing Mythra Code’s built-in Claude list because the Claude Code catalog couldn’t be read.</span>
        <Button size="sm" variant="link" onClick={() => void onClaudeRefresh()}>Try again</Button>
      </div>}
    </SettingsGroup>
    <SettingsGroup title="Model options">
      <SettingRow id="models.openai-speed" label="OpenAI speed" description="The default for the composer’s Fast switch. Fast uses OpenAI Priority processing, which costs more or uses limits faster."
        control={<AppSelectMenu portal value={local.serviceTier ?? ""} options={SERVICE_TIER_OPTIONS} ariaLabel="OpenAI speed" onChange={(value) => setLocal((current) => ({ ...current, serviceTier: value || null }))} />} />
      <SettingRow id="models.warn-before-using-max-reasoning" label="Warn before using Max reasoning" description="Ask before choosing Max, which can use far more of your allowance."
        toggle={{ checked: local.warnOnMaxReasoning !== false, onChange: (checked) => setLocal((current) => ({ ...current, warnOnMaxReasoning: checked })) }} />
    </SettingsGroup>
  </>;

  const prompts = (): ReactNode => <>
    <PromptsSettings
      active={page === "prompts" && !searching}
      visible={open}
      settings={local}
      onSettings={setLocal}
      profiles={localProfiles}
      onProfiles={setLocalProfiles}
      legacyProjectNames={legacyProjectNames}
      globalInstructionFiles={globalInstructionFiles}
      globalInstructionDiscoveryBusy={globalInstructionDiscoveryBusy}
      globalInstructionDiscoveryError={globalInstructionDiscoveryError}
      onRefreshGlobalInstructionFiles={onRefreshGlobalInstructionFiles}
      onGlobalInstructionFileSaved={onGlobalInstructionFileSaved}
      onOpenMemory={() => setAnchor((current) => ({ id: "prompts-memory", nonce: (current?.nonce ?? 0) + 1 }))}
      projectInstructions={projectInstructionsTarget ? { name: projectInstructionsTarget.name, open: () => void (async () => { if (await settleBeforeLeaving()) projectInstructionsTarget.open(); })(),
        ...(projectInstructionsTarget.openKnowledge ? { openKnowledge: () => void (async () => { if (await settleBeforeLeaving()) projectInstructionsTarget.openKnowledge?.(); })() } : {}) } : undefined}
    />
    {page === "prompts" && <div id="prompts-memory" className="settings-anchor">
      <PreferenceLearningSettings projects={projects} modelCatalogs={learningModelCatalogs} onLearnPastConversations={onLearnPastConversations} onCancelLearning={onCancelPreferenceLearning} historyProgress={preferenceHistoryProgress} onChanged={onPreferenceLearningChanged} />
    </div>}
  </>;

  const crewMode = sanitizeSubagentCrewMode(local.subagentCrewMode);
  const agentsPage = (): ReactNode => <>
    <SettingsGroup title="Defaults">
      <SettingRow id="agents.default-sub-agent-setup" label="Max running at once"
        description={<>How many sub-agents may run at once in Automatic mode. The composer’s Sub-agents menu changes it for one thread. <SettingInfo label="How sub-agents are chosen">In Automatic mode, ask for the sub-agents you want in your message, such as &ldquo;use two Opus agents&rdquo;, or let the agent decide from every signed-in provider. In My crews mode, each crew sets its own limit. Every new thread starts with sub-agents off; existing thread opt-ins are kept.</SettingInfo></>}
        control={<SubagentLimitStepper value={appAgentPolicy.maxConcurrent} label="app default" onChange={(maxConcurrent) => updateAgentPolicy({ ...appAgentPolicy, maxConcurrent }, "global")} />} />
      {activeAgentOverrideProject && <SettingRow indent label={`${activeAgentOverrideProject.name} uses its own limit: ${activeAgentOverrideProject.overrides!.subagents!.maxConcurrent}`}
        description="Threads in this project use it instead of the default above."
        control={<>
          <Button size="sm" variant="ghost" onClick={() => { setAgentEditScope(activeAgentOverrideProject.id); openSub("limits"); }}>Edit</Button>
          <Button size="sm" onClick={() => resetProjectAgentLimit(activeAgentOverrideProject.id)}>Use default limit</Button>
        </>} />}
      <SettingRow id="agents.how-chosen" stack label="How sub-agents are chosen"
        description={<>Let the agent pick, or build crews and pick one per thread in the composer. <SettingInfo label="About crews">A crew is a named set of members, each a provider and model you choose. In My crews mode the agent can only use the members of the crew you picked for the thread. A member billed to your API key still asks before it starts in each thread.</SettingInfo></>}>
        <CrewModeChoice mode={crewMode} onChange={(subagentCrewMode) => setLocal((current) => ({ ...current, subagentCrewMode }))} />
      </SettingRow>
      {policyNotice && <div className="set-row-message" role="status"><Check size={14} aria-hidden="true" /> {policyNotice}</div>}
    </SettingsGroup>
    <SettingsGroup title="Models and crews">
      <SettingRow id="agents.crews" label="Crews" description="Named sets of members, each a provider and model." value={`${local.childAgentPresets.length} of ${MAX_CHILD_AGENT_PRESETS}`} onOpen={() => openSub("crews", "agents.crews")} />
      <SettingRow id="agents.openrouter-models" label="OpenRouter models" description="Sub-agents use OpenRouter only with these models."
        value={(local.subagentOpenRouterModels ?? []).length ? `${(local.subagentOpenRouterModels ?? []).length} of ${MAX_SUBAGENT_MODEL_HINTS}` : "None"} onOpen={() => openSub("openrouter", "agents.openrouter-models")} />
      <SettingRow id="agents.when-to-use-each-model" label="Model guidance" description="Notes that help parents choose a model."
        value={(local.subagentModelGuidance ?? []).length ? `${(local.subagentModelGuidance ?? []).length} ${(local.subagentModelGuidance ?? []).length === 1 ? "note" : "notes"}` : "None"} onOpen={() => openSub("guidance", "agents.when-to-use-each-model")} />
      <SettingRow id="agents.custom-agents" label="Custom agents" description="Specialists with their own instructions."
        value={agents.length ? String(agents.length) : "None"} onOpen={() => openSub("custom", "agents.custom-agents")} />
      <SettingRow id="agents.project-limits" label="Per-project limits" description="The sub-agent switch for older threads, and limits for single projects."
        value={projectsWithOwnLimit ? `${projectsWithOwnLimit} ${projectsWithOwnLimit === 1 ? "project" : "projects"}` : "None"} onOpen={() => openSub("limits", "agents.project-limits")} />
    </SettingsGroup>
    <SettingsGroup title="Behavior">
      <SettingRow id="agents.automatic-follow-ups" label="Automatic follow-ups"
        description={<span id={`${followUpLimitId}-help`}>How many times a parent agent can continue on its own before pausing. <SettingInfo label="How automatic follow-ups work">Applies to managed parents on this computer. Each follow-up uses your plan or credits like any model turn. Saved changes apply to the next automatic follow-up. Choose &ldquo;Continue with&rdquo; to resume a paused run with a fresh count.</SettingInfo></span>}
        control={<>
          {followUpLimited && <span className="set-inline-number">
            <input ref={scrollableNumberInputRef} id={`${followUpLimitId}-count`} className="set-input set-input-number" type="number" inputMode="numeric" min={1} max={MAX_PARENT_FOLLOW_UP_LIMIT} step={1} autoComplete="off"
              aria-label="Follow-ups before pausing" aria-describedby={`${followUpLimitId}-help${followUpLimitInvalid ? ` ${followUpLimitId}-error` : ""}`} aria-invalid={followUpLimitInvalid}
              value={followUpLimitText ?? String(followUpLimit)} onChange={(event) => editFollowUpLimit(event.target.value)} onBlur={() => { if (!followUpLimitInvalid) setFollowUpLimitText(null); }} />
          </span>}
          <SegmentedControl size="sm" label="Automatic follow-up limit" value={followUpLimited ? "limited" : "unlimited"}
            options={[{ value: "limited", label: "Limited" }, { value: "unlimited", label: "Unlimited" }]} onChange={(value) => setFollowUpLimitUnlimited(value === "unlimited")} />
        </>}>
        {followUpLimitInvalid && <p id={`${followUpLimitId}-error`} className="set-row-error" role="alert">Enter a whole number from 1 to {MAX_PARENT_FOLLOW_UP_LIMIT.toLocaleString()}, or choose Unlimited.</p>}
      </SettingRow>
      <SettingRow id="agents.archive-sub-agent-threads-automatically" label="Archive sub-agent threads automatically"
        description={<>Moves finished sub-agent threads to Archived once their parent is done. <SettingInfo label="When sub-agent threads are archived">V2 assignments also need sign-off from the parent or you. Active work and pending guidance stay visible.</SettingInfo></>}
        toggle={{ checked: local.autoArchiveSubagentThreads, onChange: (checked) => setLocal((current) => ({ ...current, autoArchiveSubagentThreads: checked })) }} />
    </SettingsGroup>
    <SettingsGroup title="Preview">
      <SettingRow id="agents.preview-features" label={<>Mythra Code sub-agents V2 <span className="set-badge">Preview</span></>}
        description={<>
          Lets parents and sub-agents message each other while work continues. Native Claude Code and Codex CLI sub-agents aren&rsquo;t affected.
          {managedSubagentV2LockedReason && <span className="set-desc-line" role="status">{managedSubagentV2LockedReason}</span>}
          {managedSubagentV2DraftLocked && <span className="set-desc-line">Waiting to switch V2 {local.managedSubagentV2 === true ? "on" : "off"}. It stays {settings.managedSubagentV2 === true ? "on" : "off"} until the current work allows the change.</span>}
        </>}
        control={managedSubagentV2DraftLocked ? <Button size="sm" variant="ghost" onClick={() => setLocal((draft) => ({ ...draft, managedSubagentV2: settings.managedSubagentV2 === true }))}>Keep current</Button> : undefined}
        toggle={{ checked: local.managedSubagentV2 === true, disabled: Boolean(managedSubagentV2LockedReason), onChange: (checked) => setLocal((draft) => ({ ...draft, managedSubagentV2: checked })) }} />
    </SettingsGroup>
  </>;

  const agentsSub = (name: string): ReactNode => {
    if (name === "crews") return <SettingsGroup bare>
      {crewMode === "automatic" && <Banner tone="info" className="settings-page-banner" action={<Button size="sm" variant="link" onClick={() => setLocal((current) => ({ ...current, subagentCrewMode: "crews" }))}>Use My crews</Button>}>
        Sub-agents are chosen automatically. Switch to My crews to use a saved crew.
      </Banner>}
      <CrewSettingsEditor crews={local.childAgentPresets} defaultCrewId={local.defaultCrewId} readiness={childAgentReadiness} modelCatalogs={subAgentModelCatalogs}
        modelFavorites={modelFavorites} onToggleModelFavorite={onToggleModelFavorite}
        onChange={(childAgentPresets, defaultCrewId) => setLocal((current) => ({ ...current, childAgentPresets, defaultCrewId }))} />
    </SettingsGroup>;
    if (name === "openrouter") return <SettingsGroup bare note={<>Billed per token to your OpenRouter key. <SettingInfo label="About OpenRouter for sub-agents">While this list is empty, OpenRouter isn&rsquo;t offered to sub-agents. A parent uses one of these models only when you ask for OpenRouter or name the model. The first time one of them would run in a thread, Mythra Code asks you to allow it, unless it&rsquo;s one of OpenRouter&rsquo;s free models (ending in <code>:free</code>).</SettingInfo></>}>
      <SubagentOpenRouterModels value={local.subagentOpenRouterModels ?? []} catalog={openRouterModels} ready={childAgentReadiness.openRouterReady}
        favorites={favoriteModels(modelFavorites, "openrouter")}
        {...(onToggleModelFavorite ? { onToggleFavorite: (model: string) => onToggleModelFavorite("openrouter", model) } : {})}
        {...(onDiscoverOpenRouterModels ? { onSearch: onDiscoverOpenRouterModels } : {})}
        onOpenAccounts={() => openAccount("openrouter")}
        onChange={(subagentOpenRouterModels) => setLocal((current) => ({ ...current, subagentOpenRouterModels }))} />
    </SettingsGroup>;
    if (name === "guidance") return <SettingsGroup bare
      note={<>Suggestions only: notes never add sub-agents and don&rsquo;t affect native Claude Code and Codex CLI sub-agents.</>}
      actions={<Button size="sm" icon={ChevronRight} disabled={(local.subagentModelGuidance ?? []).length >= MAX_SUBAGENT_MODEL_GUIDANCE || Boolean(guidanceDraft && guidanceDraft.index === null)} onClick={() => guidanceAddRef.current?.()}>Add model</Button>}>
      <SubagentModelGuidanceEditor addRef={guidanceAddRef} value={local.subagentModelGuidance ?? []} draft={guidanceDraft} onDraftChange={setGuidanceDraft}
        modelCatalogs={subAgentModelCatalogs} modelFavorites={modelFavorites} onToggleModelFavorite={onToggleModelFavorite} onDiscoverOpenRouterModels={onDiscoverOpenRouterModels}
        onChange={(subagentModelGuidance) => setLocal((current) => ({ ...current, subagentModelGuidance }))} />
    </SettingsGroup>;
    if (name === "custom") return <CustomAgentsSettings sectionId="subagents-custom" agents={agents} onAgents={onAgents} drafts={harnessDrafts} onDrafts={setHarnessDrafts} />;
    if (name === "limits") return <>
      <SettingsGroup title="Edit defaults for">
        <SettingRow label="Scope" description="The switch below only affects older threads that still use defaults. New threads start with sub-agents off."
          control={<AppSelectMenu portal ariaLabel="Sub-agent defaults scope" value={agentEditScope} options={[
            { value: "global", label: "App defaults", detail: "Chats and projects without their own" },
            ...localProjects.map((project) => ({ value: project.id, label: project.name, detail: "This project only" })),
          ]} onChange={setAgentEditScope} />} />
      </SettingsGroup>
      <SettingsGroup bare>
        <SubagentPolicyEditor policy={editedAgentPolicy} disabled={false} scopeLabel={editedAgentProject ? editedAgentProject.name : "app default"} onChange={(policy) => updateAgentPolicy(policy, agentEditScope)} />
      </SettingsGroup>
      {policyNotice && <p className="set-footnote" role="status">{policyNotice}</p>}
      {editedAgentProject?.overrides?.subagents && <SettingsGroup>
        <SettingRow danger label="Use app defaults for this project" description={`${editedAgentProject.name} follows the app’s sub-agent defaults again.`}
          control={<Button size="sm" variant="danger" onClick={() => clearProjectAgentPolicy(editedAgentProject.id)}>Use app defaults</Button>} />
      </SettingsGroup>}
    </>;
    return null;
  };

  const skillsPage = (): ReactNode => <>
    <SettingsBlock id="skills.your-skills">
      <SkillLibrary
        active={open}
        menuScale={(local.uiScale ?? 100) / 100}
        onInstallOfficial={onInstallOfficialSkill}
        officialInstallFailure={officialSkillInstallFailure}
        officialInstallingId={officialSkillInstallingId}
        openSkillRequest={openSkillRequest}
        onOpenSkillRequestConsumed={onOpenSkillRequestConsumed}
        onAnalyzeSkill={open ? onAnalyzeSkill : undefined}
        folder={skillsFolder}
        skills={skills}
        removedSkills={removedSkills}
        busy={skillsBusy}
        error={skillsError}
        onChooseFolder={onChooseSkillsFolder}
        onRefresh={onRefreshSkills}
        onImport={onImportSkills}
        onCreate={onCreateSkill}
        onRead={onReadSkill}
        onUpdate={onUpdateSkill}
        onRename={onRenameSkill}
        onToggle={onToggleSkill}
        onRemove={onRemoveSkill}
        onRestore={onRestoreSkill}
      />
    </SettingsBlock>
    <div id="skills-mcp" className="settings-anchor">
      <SettingsBlock id="tools.mcp-servers">
        <McpServerSettings mcpServers={mcpServers} onMcpChanged={onMcpChanged} onSignIn={workspaceToolsAvailable ? () => void openWorkspaceTools() : undefined} drafts={harnessDrafts} onDrafts={setHarnessDrafts} />
      </SettingsBlock>
    </div>
    <SettingsBlock id="tools.language-tools"><LanguageToolsSettings /></SettingsBlock>
    <SettingsGroup>
      <SettingRow id="skills.in-this-thread" label={<><PanelRight size={14} aria-hidden="true" className="set-label-icon" /> See what this thread can use</>}
        description={workspaceToolsAvailable ? "Live skills and MCP servers for the open project, in Tools." : "Open a project first to see its live skills and MCP servers."}
        disabled={!workspaceToolsAvailable} onOpen={() => void openWorkspaceTools()} />
    </SettingsGroup>
  </>;

  const projectsPage = (): ReactNode => <>
    <SettingsGroup title="Model permissions">
      <SettingRow id="projects.project-tools" label="Let models run your project and checks"
        description={<>Run, Checks, Git status and pull request tools in every project on this computer. Changes apply on the next message. <SettingInfo label="About project controls">
          <p>Models use the commands saved for the thread’s folder or worktree. Ask to act requires approval before starting them. Full access starts them without asking. Read only allows status and output requests.</p>
          <p>Creating a pull request always requires approval. These controls are unavailable to sub-agents, workflows, scheduled prompts, threads driven from another device and threads using provider-native sub-agents.</p>
        </SettingInfo></>}
        toggle={{ checked: settings.projectControlTools !== false, onChange: (enabled) => { onModelAccessChange("projectControlTools", enabled); setLocal((current) => ({ ...current, projectControlTools: enabled })); } }} />
    </SettingsGroup>
    <SettingsGroup title="New project threads">
      <SettingRow id="projects.set-up-git-automatically" label="Set up Git automatically"
        description={<>Creates a local Git repository when a new thread starts in a folder that has none. <SettingInfo label="What automatic Git setup does">Existing repositories are left untouched. Mythra Code doesn&rsquo;t create commits or publish anything to GitHub.</SettingInfo></>}
        toggle={{ checked: local.automaticGitInitialization === true, onChange: (checked) => setLocal((current) => ({ ...current, automaticGitInitialization: checked })) }} />
    </SettingsGroup>
    <SettingsBlock id="projects.project-overrides">
      <ProjectList projects={localProjects} activeProjectId={activeProjectId} onOpen={(id) => openSub(`project:${id}`, `projects.project.${id}`)} />
      <ProjectProfiles projects={localProjects} activeProjectId={activeProjectId} onProjects={setLocalProjects}
        onAppliedToActive={(project) => {
          const defaults = project.overrides?.defaults;
          onThemePreview(defaults?.theme ?? local.theme);
          onEffortSliderPreview(defaults?.effortSlider ?? local.effortSlider);
          onChatFontPreview(defaults?.chatFont ?? local.chatFont);
        }} />
    </SettingsBlock>
  </>;

  const automations = (): ReactNode => <>
    <SettingsBlock id="workflows.agent-workflows">
      <WorkflowManager workflows={workflows} runs={workflowRuns} projects={projects} skills={skills} settings={local} onWorkflows={onWorkflows}
        onRun={async (...args) => { if (await settleBeforeLeaving()) await onRunWorkflow(...args); }} onStop={onStopWorkflow} onOpenRun={openRun} />
    </SettingsBlock>
    <SettingsGroup>
      <SettingRow id="scheduled-tasks.scheduled-tasks" label="Schedules" description="Recurring prompts and workflows that start on their own."
        value={schedules.length ? `${schedules.length} scheduled` : "None"} onOpen={() => openSub("schedules", "scheduled-tasks.scheduled-tasks")} />
    </SettingsGroup>
    <SettingsBlock id="workflows.quick-actions">
      <QuickActionsSettings actions={actions} onActions={onActions} drafts={harnessDrafts} onDrafts={setHarnessDrafts} />
    </SettingsBlock>
  </>;
  const schedulesSub = (): ReactNode => (
    <WorkflowManager workflows={workflows} runs={workflowRuns} projects={projects} skills={skills} settings={local} onWorkflows={onWorkflows}
      onRun={async (...args) => { if (await settleBeforeLeaving()) await onRunWorkflow(...args); }} onStop={onStopWorkflow} onOpenRun={openRun}
      scheduleView={{ visible: open, schedules, scheduleRuns, onSchedules, modelCatalogs: subAgentModelCatalogs, onDiscoverOpenRouterModels }} />
  );

  const usagePage = (): ReactNode => <>
    {usageTab === "limits" && <SettingsGroup title="Display">
      <SettingRow id="usage.read-limits-as" label="Read limits as"
        description={<>How subscription limits read everywhere a live quota appears. Example: 5h window {usagePercentLabel(42, local.usageDisplay)}.</>}
        control={<SegmentedControl<UsageDisplayMode> size="sm" label="Read limits as" value={local.usageDisplay}
          options={[{ value: "remaining", label: "Remaining" }, { value: "consumed", label: "Used" }]} onChange={(usageDisplay) => setLocal((current) => ({ ...current, usageDisplay }))} />} />
    </SettingsGroup>}
    {open && <ErrorBoundary label="usage">
      <Suspense fallback={<div className="settings-loading"><PixelWorkingMark /><span>Loading usage…</span></div>}>
        <UsagePage tab={usageTab} onTab={setUsageTab} limits={usageLimits} onRefreshLimits={onRefreshUsageLimits} onRetryOpenRouterCredits={onRetryOpenRouterCredits}
          onRefreshPricing={onRefreshUsagePricing} openRouterPricingError={openRouterPricingError} />
      </Suspense>
    </ErrorBoundary>}
    {usageTab === "prices" && open && <SettingsBlock id="usage.prices"><FrontierPricingSettings onRefreshAvailableModels={onRefreshAvailableModels} /></SettingsBlock>}
  </>;

  const advanced = (): ReactNode => <>
    <SettingsGroup title="Terminal">
      <SettingRow id="system.terminal-history" label="Terminal history" description="How much output each terminal keeps in memory."
        control={<AppSelectMenu portal value={String(local.terminalScrollback)} options={TERMINAL_SCROLLBACK_OPTIONS} ariaLabel="Terminal history" onChange={(value) => setLocal((current) => ({ ...current, terminalScrollback: Number(value) }))} />} />
      <SettingRow id="system.stop-long-running-commands-after" label="Stop long-running commands"
        description={<span id={`${terminalTimeoutId}-help`}>A time limit for new commands started from Terminal or Run. <SettingInfo label="How the command time limit works">Commands already running keep the limit they started with. With no limit, a command runs until it exits or you stop it. Provider tool runs, quick actions and project checks keep their own limits.</SettingInfo></span>}
        control={terminalTimeoutEnabled ? <span className="set-inline-number">
          <input ref={scrollableNumberInputRef} id={`${terminalTimeoutId}-minutes`} className="set-input set-input-number" type="number" inputMode="numeric" min={1} max={MAX_TERMINAL_TIMEOUT_MINUTES} step={1} autoComplete="off"
            aria-label="Minutes before stopping" aria-describedby={terminalTimeoutInvalid ? `${terminalTimeoutId}-error` : `${terminalTimeoutId}-help`} aria-invalid={terminalTimeoutInvalid}
            value={terminalTimeoutText ?? String(terminalTimeoutMinutes)} onChange={(event) => editTerminalTimeout(event.target.value)} onBlur={() => { if (!terminalTimeoutInvalid) setTerminalTimeoutText(null); }} />
          <span>min</span>
        </span> : <span className="set-value">No limit</span>}
        toggle={{ checked: terminalTimeoutEnabled, onChange: (checked) => setTerminalTimeoutEnabled(checked) }}>
        {terminalTimeoutInvalid && <p id={`${terminalTimeoutId}-error`} className="set-row-error" role="alert">
          {/^\d+$/.test(terminalTimeoutText?.trim() ?? "") && Number(terminalTimeoutText) > 0
            ? `Enter ${MAX_TERMINAL_TIMEOUT_MINUTES.toLocaleString()} minutes or fewer, or turn the limit off.`
            : "Enter a whole number of minutes, 1 or more."}
        </p>}
      </SettingRow>
    </SettingsGroup>
    <SettingsGroup title="Privacy">
      <SettingRow id="system.record-last-turn-instructions" label="Record last-turn instructions"
        description={<>Keeps a local copy of what the agent was told on its last turn. <SettingInfo label="About instruction records">Covers up to 24 threads, with the first 32,000 instruction characters of each. Records can hold private prompts, learned preferences and skill text, and stay on this device. Open them in Tools → Usage → Request details. Turning this off stops new records; delete existing ones below.</SettingInfo></>}
        toggle={{ checked: instructionRecording, disabled: instructionRecordBusy, onChange: (checked) => {
          try {
            setTurnContextRecordingEnabled(checked);
            setInstructionRecordError("");
            setInstructionRecordStatus("");
          } catch { setInstructionRecordError("Couldn’t save this privacy preference. Try again."); }
        } }} />
      <SettingRow id="system.delete-instruction-records" danger label="Delete instruction records"
        description={`${instructionRecordCount} saved ${instructionRecordCount === 1 ? "thread" : "threads"}. Also turns recording off; chats and instruction files stay.`}
        control={<Button size="sm" variant="danger" icon={Trash2} busy={instructionRecordBusy} disabled={!instructionRecordCount && !instructionRecordError} onClick={() => {
          void (async () => {
            if (!await confirmDialog("Delete all saved instruction records on this device and turn recording off?\n\nYour chats and original instructions stay.", { confirmLabel: "Delete records", inApp: true, tone: "danger" })) return;
            setInstructionRecordBusy(true);
            setInstructionRecordError("");
            setInstructionRecordStatus("");
            try {
              clearTurnContextReceipts();
              if (isTauri()) await flushPendingStateWrites();
              setInstructionRecordStatus("Instruction records deleted. Recording is off.");
            } catch { setInstructionRecordError("Recording has stopped, but deleting couldn’t be confirmed. Try again."); }
            finally { setInstructionRecordBusy(false); }
          })();
        }}>Delete records</Button>} />
      {instructionRecordError && <div className="set-row-message is-error" role="alert">{instructionRecordError}</div>}
      {instructionRecordStatus && <div className="set-row-message" role="status">{instructionRecordStatus}</div>}
    </SettingsGroup>
    <SettingsGroup title="Diagnostics">
      <SettingRow id="system.export-a-diagnostic-bundle" label="Export a diagnostic bundle" description="Runtime details, recent errors and performance samples, saved as JSON where you choose. Nothing is sent; check it before you share it."
        control={<Button size="sm" onClick={() => void exportDiagnosticBundle()}>Export…</Button>} />
      {runtimeStatus?.warning && <div className="set-row-message is-attention" role="status">{runtimeStatus.warning}</div>}
      <SettingRow id="system.performance-overlay" label="Performance overlay" description="Frame rate, slow frames and memory in a corner of the window."
        toggle={{ checked: performanceOverlay, onChange: (checked) => setPerformanceOverlayEnabled(checked) }} />
      <RecentPerformancePanel active={open && page === "system"} />
      <RecentErrorsPanel active={open && page === "system"} />
    </SettingsGroup>
  </>;

  const renderPage = (target: SettingsPage): ReactNode => {
    switch (target) {
      case "general": return general();
      case "appearance": return appearance();
      case "voice": return <SettingsBlock id="voice.transcription">
        <TranscriptionSettings visible={open} value={local.transcription} onChange={(transcription) => setLocal((current) => ({ ...current, transcription }))}
          accountOpenRouterKeySaved={openRouterReady} onOpenAccounts={() => openAccount("openrouter")} />
      </SettingsBlock>;
      case "models": return models();
      case "prompts": return prompts();
      case "agents": return agentsPage();
      case "skills": return skillsPage();
      case "projects": return projectsPage();
      case "workflows": return automations();
      case "github": return <GitHubPage status={githubStatus} busy={githubBusy} loginPending={githubLoginPending} signInError={githubSignInError}
        onSignIn={onGitHubSignIn} onRefresh={onGitHubRefresh} onClone={onGitHubClone} />;
      case "devices": return <SettingsBlock id="devices.let-my-other-computers-use-this-one"><DevicesSettings projects={projects} /></SettingsBlock>;
      case "usage": return usagePage();
      case "updates": return <UpdatesPage appUpdater={appUpdater} runtimes={developerRuntimeUpdater} codexWarning={runtimeStatus?.warning} />;
      case "system": return advanced();
    }
  };

  const subProject = sub?.startsWith("project:") ? localProjects.find((project) => project.id === sub.slice(8)) ?? null : null;
  const renderSub = (target: SettingsPage, name: string): ReactNode => {
    if (target === "general" && name === "titles") return <ThreadTitlesPage settings={local} catalogs={modelCatalogs} readiness={childAgentReadiness} onChange={setLocal} onAccounts={() => openPage("models")} />;
    if (target === "appearance" && name === "theme-tools") return <ThemeToolsSettings settings={{ customThemeTools: settings.customThemeTools, customThemeScreenshots: settings.customThemeScreenshots }}
      onAccessChange={(key, enabled) => { onModelAccessChange(key, enabled); setLocal((current) => ({ ...current, [key]: enabled })); }} />;
    if (target === "agents") return agentsSub(name);
    if (target === "workflows" && name === "schedules") return schedulesSub();
    if (target === "projects" && subProject) return <ProjectSettingsPage project={subProject} projects={localProjects} activeProjectId={activeProjectId} settings={local} catalogs={modelCatalogs}
      modelFavorites={modelFavorites} onToggleModelFavorite={onToggleModelFavorite} onDiscoverOpenRouterModels={onDiscoverOpenRouterModels} onProjects={setLocalProjects}
      onThemePreview={onThemePreview} onEffortSliderPreview={onEffortSliderPreview} onChatFontPreview={onChatFontPreview} active={open} />;
    return null;
  };
  const subHeading = (): { title: string; detail: ReactNode; lead?: ReactNode; status?: ReactNode } | null => {
    if (!sub) return null;
    if (page === "models" && ACCOUNT_PROVIDERS.has(sub)) {
      const row = accountRows.find((entry) => entry.id === sub);
      return row ? { title: row.name, detail: row.detail, lead: providerLogo(row.id), status: <SettingStatus tone={row.status.tone}>{row.status.text}</SettingStatus> } : null;
    }
    if (page === "projects" && subProject) return { title: subProject.name, detail: <span className="set-path-text" title={subProject.path}>{subProject.path}</span> };
    return SUB_TITLES[`${page}/${sub}`] ?? null;
  };

  // ---- Search: the real rows, grouped by page ----
  const results = useMemo(() => searching ? searchSettingsRows(query) : [], [query, searching]);
  const resultPages = useMemo(() => {
    const byPage = new Map<SettingsPage, SettingsRowEntry[]>();
    for (const row of results) byPage.set(row.page, [...(byPage.get(row.page) ?? []), row]);
    return SETTINGS_PAGE_ORDER.filter((id) => byPage.has(id)).map((id) => ({ page: id, rows: byPage.get(id)! }));
  }, [results]);
  const firstResult = results[0];

  const pageInfo = SETTINGS_PAGES.get(page)!;
  const heading = subHeading();
  const wide = !searching && !sub && pageInfo.wide;
  const pageActions = !searching && !sub && page === "updates" ? <CheckForUpdatesButton appUpdater={appUpdater} runtimes={developerRuntimeUpdater} /> : null;
  const compactTitle = searching ? `Results for “${query.trim()}”` : heading ? heading.title : pageInfo.label;
  const narrowOptions = SETTINGS_NAV.flatMap((group) => group.items.map((item) => ({ value: item.id, label: item.label, group: group.group })));

  const content = (): ReactNode => {
    if (searching) {
      if (!resultPages.length) return <EmptyState icon={SearchX} role="status" title={`No settings match “${query.trim()}”`}
        text="Try a shorter word, or search everything in Mythra Code."
        action={onSearchEverywhere ? { label: `Search everything (${formatKeys(["Mod", "K"])})`, onClick: () => { const text = query.trim(); void leaveThen(() => onSearchEverywhere(text))(); } } : undefined} />;
      return resultPages.map(({ page: resultPage, rows }) => {
        const info = SETTINGS_PAGES.get(resultPage)!;
        // Instructions keep one editor mounted; its results open the page.
        const linkOnly = resultPage === "prompts";
        return <section className="settings-result-group" key={resultPage} aria-label={info.label}>
          <header className="settings-result-head">
            <info.icon size={14} aria-hidden="true" />
            <h3>{info.label}</h3>
            <Button size="sm" variant="ghost" iconAfter={ChevronRight} onClick={() => openPage(resultPage)}>Open {info.label}</Button>
          </header>
          {linkOnly
            ? <SettingsGroup>{rows.map((row) => <SettingRow key={row.id} label={row.label} onOpen={() => goToRow(row)} />)}</SettingsGroup>
            : <SettingsFilter ids={rows.map((row) => row.id)} query={query}>{renderPage(resultPage)}</SettingsFilter>}
        </section>;
      });
    }
    if (page === "models") {
      // Visited account pages stay mounted (hidden) so their input survives.
      return <>
        <div hidden={Boolean(sub)}>{models()}</div>
        {mountedAccounts.map((provider) => <div key={provider} hidden={sub !== provider}>{accountPage(provider)}</div>)}
      </>;
    }
    if (sub) return renderSub(page, sub);
    return page === "prompts" ? null : renderPage(page);
  };

  if (!open) return <div ref={surfaceRef} className="settings-surface" hidden />;

  return (
    // settings-modal, settings-pane and settings-close are the old sheet's
    // names: custom themes saved before the redesign styled them (m-Th1). No
    // app CSS uses them; keep them as aliases.
    <div ref={surfaceRef} className={cx("settings-surface settings-modal", wide && "is-wide")} role="region" aria-label="Settings">
      <nav ref={navRef} className="settings-nav" aria-label="Settings">
        <div className="settings-nav-top" data-tauri-drag-region>
          <button type="button" className="settings-back settings-close" onClick={() => void requestClose()} title="Back to where you were (Esc)">
            <ArrowLeft size={14} aria-hidden="true" /><span>Back</span><kbd className="ui-kbd">Esc</kbd>
          </button>
        </div>
        <div className={cx("settings-nav-search", searching && "is-searching")}>
          <SearchField inputRef={searchRef} value={query} onChange={setQuery} placeholder="Search settings" label="Search settings" hint={formatKeys(["Mod", "F"])}
            onKeyDown={(event) => {
              if (event.key === "Enter" && firstResult) { event.preventDefault(); goToRow(firstResult); }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                const focusable = searching
                  ? contentRef.current?.querySelector<HTMLElement>("button:not(:disabled), [role='switch'], input, [tabindex='0']")
                  : navRef.current?.querySelector<HTMLElement>(".settings-nav-item");
                focusable?.focus();
              }
            }} />
          <p className="sr-only" role="status" aria-live="polite">{arrival || (searching ? (results.length ? `${results.length} ${results.length === 1 ? "setting" : "settings"} found` : "No settings found") : "")}</p>
        </div>
        <div className="settings-nav-scroll" onKeyDown={(event) => {
          // ↑/↓ walk the pages; ↑ from the first returns to search.
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".settings-nav-item")];
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          if (index < 0) return;
          event.preventDefault();
          if (event.key === "ArrowUp" && index === 0) { searchRef.current?.focus(); return; }
          buttons[Math.max(0, Math.min(buttons.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
        }}>
          {SETTINGS_NAV.map((group) => (
            <div className="settings-nav-group" key={group.group} role="group" aria-labelledby={`settings-nav-${group.group}`}>
              <span className="settings-nav-label" id={`settings-nav-${group.group}`}>{group.group}</span>
              {group.items.map(({ id, label, icon: Icon }) => {
                const current = !searching && page === id;
                const held = heldEdits.some((entry) => entry.page === id);
                const dot = held ? { label: "Has a change that can’t be saved yet", tone: "attention" }
                  : id === "updates" && anyUpdateAvailable ? { label: "Update available", tone: "accent" }
                    : id === "models" && accountAttention ? { label: "Your default provider needs attention", tone: "attention" } : null;
                return <button key={id} type="button" className={cx("settings-nav-item", current && "active")} aria-current={current ? "page" : undefined}
                  title={label} onClick={() => openPage(id)}>
                  <Icon size={14} aria-hidden="true" /><span className="settings-nav-text">{label}</span>
                  {dot && <span className={`settings-nav-dot is-${dot.tone}`} role="img" aria-label={dot.label} title={dot.label} />}
                </button>;
              })}
            </div>
          ))}
        </div>
      </nav>

      <div className="settings-page settings-pane">
        <div className="settings-page-top" data-tauri-drag-region>
          <div className="settings-narrow-nav">
            <Select value={page} options={narrowOptions} label="Settings page" onChange={(value) => openPage(value as SettingsPage)} />
          </div>
          <span className={cx("settings-compact-title", scrolled && "show")} aria-hidden="true">{compactTitle}</span>
          {/* The one save confirmation: brief, quiet, and announced. */}
          <span className={cx("settings-saved", savedFlash && "show")} role="status" aria-live="polite">{savedFlash ? <><Check size={12} aria-hidden="true" /> Saved</> : null}</span>
        </div>
        {remoteMachineActive && <div className="settings-remote-note" role="note">These settings apply to {localMachine}, not the computer you’re viewing.</div>}
        <div ref={contentRef} className="settings-scroll">
          <div className={cx("settings-column", wide && "is-wide")}>
            <header className="settings-page-head">
              {sub && !searching && <nav className="settings-breadcrumb" aria-label="Breadcrumb">
                <button type="button" onClick={() => setSub(null)}>{pageInfo.label}</button>
                <ChevronRight size={12} aria-hidden="true" />
                <span aria-current="page">{heading?.title}</span>
              </nav>}
              <div className="settings-page-title-row">
                {heading?.lead && !searching && <span className="settings-page-lead">{heading.lead}</span>}
                <h2 className="settings-page-title" tabIndex={-1}>{searching ? <>Results for &ldquo;{query.trim()}&rdquo;</> : heading ? heading.title : pageInfo.label}</h2>
                {heading?.status && !searching && <span className="settings-page-status">{heading.status}</span>}
                {pageActions && <div className="settings-page-actions">{pageActions}</div>}
              </div>
              {!searching && <p className="settings-page-description">{heading ? heading.detail : pageInfo.detail}</p>}
              {!searching && !sub && page === "appearance" && <p className="settings-page-description settings-page-hint">Reset to the default theme at any time with <kbd className="ui-kbd">{formatShortcut("resetTheme")}</kbd>.</p>}
              {page === "usage" && !searching && <Tabs<UsageTab> className="settings-page-tabs" label="Usage" value={usageTab} items={USAGE_TABS} onChange={setUsageTab} />}
            </header>
            <div className="settings-page-body" key={searching ? "search" : `${page}/${sub ?? ""}`}>
              {content()}
            </div>
            {/* Instructions keep their editors mounted while Settings is open. */}
            {!searching && <div hidden={page !== "prompts" || Boolean(sub)} className="settings-page-body">{prompts()}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
