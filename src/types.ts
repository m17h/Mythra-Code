import type { ReasoningEffort } from "./components/composer/models";
import type { JsonObject } from "./lib/codex";

export type Provider = "openai" | "openai_custom" | "openrouter" | "lmstudio" | "claude" | "cursor";
/** A model added by hand to Experiential Labs. */
export interface OpenAiCustomModelEntry { id: string; contextWindow?: number }
/** Numeric counters remain additive; availability is independent of zero. */
export interface UsageEvidence {
  tokenAvailability?: "reported" | "partial" | "unavailable";
  cacheReadReported?: boolean;
  cacheWriteReported?: boolean;
  cacheReadUnknownTokens?: number;
  cacheWriteUnknownTokens?: number;
  serviceTier?: string;
  serviceTierSource?: "reported" | "requested" | "unknown";
  requestedServiceTier?: string;
}
export type OpenAILogoStyle = "openai" | "codex";
export type ClaudeLogoStyle = "claude" | "anthropic";
export type CursorLogoStyle = "cube" | "app-dark";
export type PermissionMode = "read-only" | "ask" | "full";
export type ThemeName = "mythra" | "light-mythra" | "legacy-mythra" | "legacy-light-mythra" | "kiwi" | "daylight" | "synthwave" | "atari";
/** A custom theme's id in the per-device library (lib/customThemes/store.ts): `ct_` + 10 of [a-z0-9]. */
export type CustomThemeId = `ct_${string}`;
/** What a theme setting stores: a built-in theme, or `custom:<id>` from the custom theme library. */
export type ThemeId = ThemeName | `custom:${CustomThemeId}`;
/** "paused" stops every custom-theme animation; absent means "on". */
export type ThemeMotionSetting = "on" | "paused";
export type EffortSliderStyle = "studio" | "pixel" | "aurora" | "astra" | "ink" | "reactor" | "comet" | "coil" | "poet";
/** Typeface family used for chat prose and the composer: a built-in stack
 * (styles.css --chat-font-<id>) or `custom:<id>` from the custom font library
 * (lib/customFonts.ts). */
export type BuiltInChatFont = "system" | "humanist" | "serif" | "mono" | "pixelify" | "vt323";
export type ChatFont = BuiltInChatFont | `custom:${string}`;
export type WorkspaceMode = "chat" | "project";
export type SettingsSection = "general" | "appearance" | "models" | "voice" | "github" | "devices" | "usage" | "prompts" | "memory" | "agents" | "workflows" | "scheduled-tasks" | "projects" | "skills" | "tools" | "system" | "updates";
export type ProjectPromptMode = "replace" | "append";

/** Voice input's own API provider, independent of every chat provider. */
export type TranscriptionProvider = "openai" | "openrouter";

/** Non-secret voice input choices. Keys live only in the OS credential store. */
export interface TranscriptionSettings {
  provider: TranscriptionProvider;
  /** Remembered per provider, so switching back restores the earlier choice. */
  models: Partial<Record<TranscriptionProvider, string>>;
}

/** @deprecated legacy, migration only. A retired project prompt profile. */
export interface ProjectPromptProfile {
  id: string;
  name: string;
  prompt: string;
  mode: ProjectPromptMode;
}

export interface ProjectDefaults {
  provider: Provider;
  model: string;
  /** Omitted appearance values continue to follow the global setting. A
   * custom theme that no longer exists falls back to the global theme. */
  theme?: ThemeId;
  effortSlider?: EffortSliderStyle;
  chatFont?: ChatFont;
}

/**
 * The command behind the top-bar Run button. Saved per project, never per
 * thread, so every conversation in the project shares one way to build or
 * start the app.
 */
export interface ProjectRunCommand {
  /** Optional idempotent preparation, run before every launch in the same shell. */
  setupCommand?: string;
  /** Shell command, run from the project folder (or the thread's worktree). */
  command: string;
  /** Optional short label shown on the button, e.g. "Dev server". */
  label?: string;
  updatedAt: number;
}

export interface ProjectCheckCommand {
  command: string;
  updatedAt: number;
}

export interface ProjectOverrides {
  /** Opt-in defaults configured from Settings → Projects. */
  defaults?: ProjectDefaults;
  /** What the top-bar Run button executes for this project. */
  run?: ProjectRunCommand;
  /** User-triggered tests or validation, independent of the launch command. */
  check?: ProjectCheckCommand;
  /** @deprecated legacy, migration only. Retired project app prompt; never sent. Project CLAUDE.md / AGENTS.md replace it. */
  systemPrompt?: string;
  /** @deprecated legacy, migration only. */
  systemPromptMode?: ProjectPromptMode;
  /** @deprecated legacy, migration only. Retired project prompt profiles. */
  systemPromptProfiles?: ProjectPromptProfile[];
  /** @deprecated legacy, migration only. */
  systemPromptProfileId?: string;
  /** Complete project-local delegation settings; absent means inherit global. */
  subagents?: ProjectSubagentSettings;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  pinned?: boolean;
  isChat?: boolean;
  worktree?: { source: string; branch: string };
  /** Per-project settings; unset fields inherit the global settings. */
  overrides?: ProjectOverrides;
}

export interface Thread {
  id: string;
  name: string | null;
  preview: string;
  cwd: string;
  /** Durable Codex rollout path when this thread is app-server backed. */
  path?: string | null;
  updatedAt: number;
  modelProvider: string;
  /** Provider-reported configured model, not per-turn execution telemetry. */
  model?: string | null;
  turns?: Turn[];
  /** Codex app-server metadata for provider-native collaboration children. */
  parentThreadId?: string | null;
  threadSource?: string;
  agentNickname?: string | null;
  agentRole?: string | null;
  agentPath?: string | null;
  canAcceptDirectInput?: boolean;
}

export interface Turn {
  id: string;
  items: ThreadItem[];
  status?: "completed" | "interrupted" | "failed" | "inProgress";
}

export interface AgentQuestion {
  id?: string;
  secret?: boolean;
  title: string;
  options?: string[] | null;
}

export interface ThreadItem {
  id?: string;
  type: string;
  text?: string;
  /** Native Codex channel; null/absent is unknown, never inferred from text. */
  phase?: "commentary" | "final_answer" | null;
  questions?: AgentQuestion[] | null;
  content?: Array<{ type: string; text?: string; path?: string; name?: string }> | string[];
  command?: string;
  /** Provider-native web search item query, retained for its activity row. */
  query?: string;
  cwd?: string;
  status?: string;
  aggregatedOutput?: string | null;
  exitCode?: number | null;
  changes?: unknown[];
  summary?: string[];
  tool?: "spawnAgent" | "sendInput" | "resumeAgent" | "wait" | "closeAgent" | "sendMessage" | "followupTask" | "interruptAgent" | "listAgents";
  prompt?: string | null;
  receiverThreadIds?: string[];
  /** Model requested by the collaboration tool, not execution evidence. */
  model?: string | null;
  agentsStates?: Record<string, { status?: string; model?: string; message?: string | null } | string>;
  agentThreadId?: string;
  agentModel?: string;
  agentPath?: string;
  kind?: string;
}

export interface MessageAttachment {
  path: string;
  name: string;
  kind: "image";
}

export interface SkillReference {
  start: number;
  end: number;
  name: string;
  path: string;
}

/** Provider-native evidence, never inferred from an available-skill catalog or
 * assistant prose. `selected` means Codex retained a skill input, not proof of
 * an otherwise unreported automatic activation. */
export interface SkillUsage {
  name: string;
  path?: string;
  source: "claude-skill-tool" | "codex-skill-input";
  status: "pending" | "loaded" | "failed" | "selected";
}

/** Native resolution provenance. Instructions stay in the provider prompt,
 * while history retains only identities, dependencies, and load outcomes. */
export interface SkillDependencyReport {
  version: 1;
  limits: {
    maxDepth: 4;
    maxSkills: 8;
    maxFiles: 24;
    maxCharacters: 120000;
    maxFileBytes: 1048576;
  };
  roots: Array<{ nodeId: string; channel: "system" | "user"; name: string }>;
  nodes: Array<{
    id: string;
    kind: "skill" | "document";
    name: string;
    path: string;
    status: "loaded" | "blocked";
    characterCount: number;
    depth: number;
    contentHash?: string;
  }>;
  edges: Array<{ from: string; to: string; reference: string }>;
  issues: Array<{
    code: string;
    message: string;
    rootName?: string;
    chain: string[];
    sourcePath?: string;
    reference?: string;
    /** Existing report node responsible for this failure; omitted for report-level limits. */
    targetNodeId?: string;
    /** Existing parent node that referenced the blocked target, when known. */
    sourceNodeId?: string;
  }>;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  questions?: AgentQuestion[];
  questionRequestId?: string | number;
  questionRequestItemId?: string;
  /** Correlates an optimistic send with its provider-assigned item ID. */
  clientMessageId?: string;
  /**
   * Generated by Mythra Code, not authored by the user. The row keeps its user
   * role because a user message is the timeline's turn boundary.
   */
  provenance?: "mythra-notice";
  /** Images submitted with this user turn, retained for the transcript UI. */
  attachments?: MessageAttachment[];
  /** Exact skill sources captured when this authored prompt was prepared. An
   * empty array records that none resolved and forbids later name retargeting. */
  skillReferences?: SkillReference[];
  skillsFolder?: string;
  skillDependencies?: SkillDependencyReport;
  skillUsage?: SkillUsage[];
  streaming?: boolean;
  /** Normalized provider channel. Older/local transcripts can omit it. */
  phase?: "commentary" | "final";
  timelineOrder?: number;
  /** Runtime turn identity keeps steering inside the turn it belongs to. */
  turnId?: string;
  turnStatus?: Turn["status"];
  /** Wall-clock duration copied onto completed turn entries for timeline summaries. */
  turnDurationMs?: number;
  /** When this row first appeared on this computer (epoch ms). Set for local
   * sends and live replies only; history read back from a provider has none,
   * and the transcript then shows no time rather than a guessed one. */
  createdAt?: number;
  /** Model and reasoning effort the user's turn was sent with (user rows only),
   * captured at dispatch so each answer's header can name them. */
  model?: string;
  effort?: string;
  /** Local delivery feedback for guidance inserted into an already-active turn.
   * "queued": the provider has the steer but has not read it yet (Claude
   * reads steering between steps, so a waiting sub-agent delays it).
   * "read": the provider started acting on it.
   * "unconfirmed": receipt was uncertain, or the turn ended before a read. */
  steerStatus?: "sending" | "accepted" | "queued" | "read" | "unconfirmed";
  /** The provider-side id of a steered message (Claude: the stream-json
   * message UUID), matched to its queued/started/completed lifecycle. */
  steerRuntimeId?: string;
}

export type CoordinationTool = "spawn_mythra_agent" | "agent_status" | "collect_agent" | "cancel_agent"
  | "send_agent_message" | "accept_agent" | "message_parent" | "read_parent_messages" | "propose_agent_settings";

/** Exact own-server identity captured before provider input/output is trimmed.
 * Legacy rows omit this evidence; display titles alone never supply an owner. */
export interface CoordinationMetadata {
  provenance: "mythra_agents";
  tool: CoordinationTool;
  childId?: string;
  messageId?: string;
  /** Bounded structured result headers, never the child's result or mailbox. */
  receipt?: Record<string, unknown>;
}

export interface ActivityToolEvidence {
  /** Provider tool name, e.g. Read, Grep, Edit, MultiEdit, Write, WebFetch, apply_patch. */
  name: string;
  path?: string;
  pattern?: string;
  query?: string;
  url?: string;
  /** Edit / MultiEdit replacements, each side bounded. */
  edits?: Array<{ old: string; new: string }>;
  /** Write: the new file's text, bounded. */
  content?: string;
  /** Codex file changes: unified diff per path, bounded. `delete` marks a
   * removed file, whose diff is its old content rather than hunks. */
  patches?: Array<{ path: string; diff: string; kind?: "delete" }>;
  /** Some text was cut to keep the transcript small. */
  truncated?: boolean;
}

export interface Activity {
  id: string;
  /** Receipt from this turn's saved project Checks runner. A successful
   * tool invocation alone says nothing about the command's exit status. */
  projectCheck?: { status: "passed" | "failed" | "error" | "cancelled"; exitCode: number | null };
  /** `compaction` marks where a provider summarised its own conversation
   * history. It is a landmark, not work: the visible transcript is unchanged. */
  kind: "command" | "file" | "reasoning" | "agent" | "warning" | "compaction";
  /** Tool category attributed from provider-native identity rather than its
   * display title, which may be a path or arbitrary user-facing prose. */
  workType?: "research" | "files" | "commands";
  title: string;
  detail?: string;
  /** Remote viewer only: the host's excerpt of the newest thinking text of a
   * reasoning row whose `detail` arrived shortened. The live line reads it. */
  thought?: string;
  status?: string;
  /** Loading outcomes remain independent of the surrounding turn outcome. */
  skillUsage?: SkillUsage[];
  /** Claude status/boundary UUIDs differ; retain their association on the row
   * so event replays remain idempotent after a transcript reload. */
  compaction?: { boundaryId?: string; endStatusId?: string };
  coordination?: CoordinationMetadata;
  /** Structured sub-agent identity for the animated timeline dispatch card.
   * Generic agent-shaped activities such as plans intentionally omit this. */
  agent?: {
    action: "spawn" | "sendInput" | "resume" | "wait" | "close" | "status";
    provider?: Provider;
    model?: string;
    requestedModel?: string;
    modelSource?: "configured" | "execution";
    progress?: string;
    result?: string;
    task?: string;
    count?: number;
    /** Runtime thread identities represented by this activity. They let the
     * parent turn settle only children that are no longer genuinely active. */
    threadIds?: string[];
    /** Exact observed native assignment per represented child, independent of
     * this lifecycle/tool event's own id. Missing legacy evidence is unknown. */
    activationIds?: Record<string, string>;
    /** Exact mailbox entry creation time; message ids can be reused after clear. */
    messageCreatedAt?: number;
  };
  /** Number of concrete operations represented by a grouped runtime activity. */
  itemCount?: number;
  /** Bounded provider tool evidence kept after a tool's result replaces
   * `detail`, so the transcript can name the step ("Searched "x" in src") and
   * draw an edit's real diff. Older rows omit it; their detail is used. */
  tool?: ActivityToolEvidence;
  timelineOrder?: number;
  turnId?: string;
  turnStatus?: Turn["status"];
  /** Wall-clock duration copied onto completed turn entries for timeline summaries. */
  turnDurationMs?: number;
}

export interface Account {
  type?: string;
  email?: string | null;
  planType?: string | null;
}

export interface PendingApproval {
  /** Local native Codex request identity. Never a reusable authorization. */
  requestKey?: string;
  id: number | string;
  method: string;
  params: JsonObject;
  threadId: string;
  receivedAt: number;
}

/** @deprecated legacy, migration only. A retired global prompt profile (kiwi.promptProfiles). */
export interface PromptProfile {
  id: string;
  name: string;
  prompt: string;
  /** Optional provider layers were added after the original global-only profiles. */
  codexPrompt?: string;
  claudePrompt?: string;
  /** A local instruction-file snapshot; never activates itself. */
  source?: {
    kind: "global-instruction-file";
    provider: "openai" | "claude";
    path: string;
    contentHash?: string;
  };
}

export interface ThreadReasoning {
  reasoningEffort: ReasoningEffort;
  ultra: boolean;
}

export interface CustomAgentProfile {
  id: string;
  name: string;
  description: string;
  instructions: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  permission?: PermissionMode;
  enabled: boolean;
}

/**
 * One provider/model destination a root agent is allowed to delegate to.
 * `id` is the only value a model ever writes, so a spawn can never name a
 * provider/model pair the user did not approve.
 */
export interface ChildAgentTarget {
  id: string;
  provider: Provider;
  /** Provider-specific model identity; empty means the provider default. */
  model: string;
  label: string;
  description: string;
  enabled: boolean;
  reasoningMode: "inherit" | "fixed" | "agent";
  reasoningEffort: ReasoningEffort;
  reasoningMaxEffort: ReasoningEffort;
  /** This worker's own compaction window; omitted means provider default. */
  autoCompactTokens?: number;
  /**
   * Present on an automatic worker slot, whose model the parent chooses for
   * each spawn. Lists model IDs to suggest; `model` is the default. Absent on
   * a legacy user-configured destination, whose model is fixed.
   */
  models?: string[];
  /** Billed per token: the parent uses it only when the user names it. */
  perToken?: true;
  /** Kept only so its unfinished child can continue; admits no new spawn. */
  heldOnly?: true;
  /**
   * On a captured crew slot published under an alias: the ID of the crew
   * member it belongs to, so later captures keep that alias with its member
   * whatever the member is renamed to. Renderer bookkeeping only; never sent
   * to the bridge and never part of a saved crew.
   */
  crewMemberId?: string;
  /**
   * On a captured crew slot: the crew it was captured from (`crew:<id>`, or
   * `edit:` for a conversation-only crew with no saved crew behind it).
   * Member IDs are unique only within a crew, so a slot an unfinished child
   * of one crew holds is never handed to a same-ID member of another.
   * Renderer bookkeeping only, like `crewMemberId`.
   */
  crewOwner?: string;
}

export interface ChildAgentSettings {
  enabled: boolean;
  targets: ChildAgentTarget[];
}

/**
 * A reusable note about one provider/model for Mythra Code-managed crews.
 * Parents see it only for models in their approved crew; it is a preference,
 * never an approval, and is separate from a destination's own description.
 */
export interface SubagentModelGuidance {
  provider: Provider;
  /** Model ID, resolved through the provider default when sanitized. */
  model: string;
  note: string;
}

/** The single delegation route selected by this conversation. */
export type SubagentEngine = "mythra" | "native";

/** Optional provider defaults; omission lets the native runtime choose. */
export interface NativeSubagentOptions {
  claude?: { model?: string; autoCompactTokens?: number };
  codex?: { model?: string; reasoningEffort?: ReasoningEffort; autoCompactTokens?: number };
}

export interface ThreadSubagentSettings {
  enabled: boolean;
  engine: SubagentEngine;
  nativeMaxConcurrent?: number;
  /**
   * This conversation's own limit on Mythra Code sub-agents running at once
   * in Automatic mode. Absent means the project or app default.
   */
  maxConcurrent?: number;
  nativeOptions?: NativeSubagentOptions;
  /** This conversation's own compaction window, independent of delegation. */
  autoCompactTokens?: number;
  /**
   * The saved crew this conversation uses while sub-agents are set to "My
   * crews". Absent means the default crew; a removed crew also falls back.
   */
  crewId?: string;
  /**
   * Members and limit changed for this conversation only, on top of `crewId`.
   * Absent means the saved crew is used as it is.
   */
  crewEdit?: SubagentCrewEdit;
}

/** A conversation-only change to a saved crew. */
export interface SubagentCrewEdit {
  maxConcurrent: number;
  targets: ChildAgentTarget[];
}

/**
 * How Mythra Code sub-agents are chosen. `automatic`: the parent picks any
 * ready provider and model per spawn. `crews`: the parent may only use the
 * members of the crew the user picked for the conversation.
 */
export type SubagentCrewMode = "automatic" | "crews";

export interface ProjectSubagentSettings {
  enabled: boolean;
  maxConcurrent: number;
  childAgents: ChildAgentSettings;
  /**
   * Stored project overrides only: the project keeps its own switch but
   * follows the app's limit, and `maxConcurrent` is ignored.
   */
  inheritLimit?: true;
}

/** A reusable, user-named snapshot of a complete sub-agent crew policy. */
export interface ChildAgentPreset {
  id: string;
  name: string;
  policy: ProjectSubagentSettings;
}

export interface ProjectAction {
  id: string;
  name: string;
  command: string;
  icon?: string;
}

export interface ScheduleRunSettings {
  provider: Provider;
  model: string;
  /** OpenAI-compatible Responses endpoint exposed by LM Studio. */
  lmStudioBaseUrl?: string;
  permission: PermissionMode;
  /**
   * Runtime carrier for the prepared turn prompt (instruction files, skills
   * and learned preferences). Snapshots always store an empty string: the
   * files are read fresh when the run starts. Older stored snapshots can hold
   * retired app prompt text, which runners ignore.
   */
  systemPrompt: string;
  subagentsEnabled: boolean;
  subagentMax: number;
  /** Older snapshots use Mythra's managed crew. */
  subagentEngine?: SubagentEngine;
  nativeSubagentMax?: number;
  nativeSubagentOptions?: NativeSubagentOptions;
  /** The launched conversation's compaction window, not its children's. */
  autoCompactTokens?: number;
  reasoningEffort: ReasoningEffort;
  ultra: boolean;
  serviceTier: string | null;
}

export interface ScheduleRunRecord {
  id: string;
  scheduleId: string;
  scheduleName: string;
  projectId: string | null;
  threadId?: string;
  at: number;
  status: "started" | "failed";
  error?: string;
}

export type ScheduleIntervalUnit = "minutes" | "hours" | "days";
export type ScheduleThreadMode = "new" | "reuse";

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  projectId: string | null;
  /** Local folder approved for automatic runs. Absent on older definitions. */
  savedProjectPath?: string;
  /** The user-facing cadence. Legacy schedules only have intervalMinutes. */
  intervalValue?: number;
  intervalUnit?: ScheduleIntervalUnit;
  intervalMinutes: number;
  /** Omitted for legacy interval schedules. Daily times use the device's local time. */
  scheduleMode?: "interval" | "daily";
  dailyTimes?: string[];
  /** Tracks the device zone so travelling does not retain yesterday's UTC alarm. */
  dailyTimeZone?: string;
  /** Legacy schedules created a fresh thread for every trigger. */
  threadMode?: ScheduleThreadMode;
  enabled: boolean;
  nextRunAt: number;
  lastRunAt?: number;
  lastThreadId?: string;
  /** Blocks recurrence until this unacknowledged delivery is known to have settled. */
  unconfirmedThreadId?: string;
  /** Completion already known before that dispatch; cannot release its latch. */
  unconfirmedCompletedTurnId?: string;
  /** Cold reuse supplied no baseline; restored history cannot prove settlement. */
  unconfirmedBaselineUnknown?: boolean;
  run?: ScheduleRunSettings;
}

export interface ArchivedThread {
  id: string;
  label: string;
  path: string;
  archivedAt: number;
  /** Persist the provider because archived threads are removed from the live index. */
  provider?: Provider;
}

export interface ThreadHandoff {
  sourceThreadId: string;
  sourceTitle: string;
  sourceProvider: Provider;
  sourceModel: string;
  workspacePath: string;
  targetProvider: Provider;
  permission?: PermissionMode;
  createdAt: number;
  /** A frozen source identity. Never an execution directory for the new thread. */
  worktree?: { threadId: string; path: string; branch: string; baseCommit: string };
  /** Explicitly selectable, never forwarded without a choice in the new draft. */
  images?: MessageAttachment[];
}

/**
 * How a provider quota is spoken about in the UI. Providers report how much of
 * a window has been consumed; "remaining" flips that for people who think in
 * terms of what they have left.
 */
export type UsageDisplayMode = "remaining" | "consumed";

/** What the composer's send does while a turn is running. */
export type FollowUpMode = "queue" | "steer";

export interface AppSettings {
  provider: Provider;
  openAiLogo: OpenAILogoStyle;
  claudeLogo: ClaudeLogoStyle;
  cursorLogo: CursorLogoStyle;
  model: string;
  /** True preserves a chosen global model; legacy/implicit defaults may follow the latest model. */
  defaultModelExplicit?: boolean;
  /** OpenAI-compatible Responses endpoint exposed by LM Studio. */
  lmStudioBaseUrl: string;
  /** Where the Experiential Labs provider sends requests. Native reads the saved value for every request. */
  openaiCustomBaseUrl: string;
  /** Models typed by hand for Experiential Labs; they work even when its endpoint does not list them. */
  openaiCustomModels: OpenAiCustomModelEntry[];
  /** The last effort chosen on an Experiential Labs draft. Absent sends none. */
  openaiCustomEffort?: ReasoningEffort;
  permission: PermissionMode;
  /**
   * @deprecated legacy, migration only. The retired global app prompt; turns
   * no longer send it. Kept on disk so the legacy import card can offer it.
   * Derived turn settings carry the prepared prompt here at runtime.
   */
  systemPrompt: string;
  /** @deprecated legacy, migration only. Retired ChatGPT/Codex app prompt; never sent. */
  codexSystemPrompt: string;
  /** @deprecated legacy, migration only. Retired Claude app prompt; never sent. */
  claudeSystemPrompt: string;
  /** @deprecated legacy, migration only. Retired global prompt-profile selection. */
  promptProfileId: string;
  /** @deprecated legacy, migration only. Project files are always read now. */
  projectInstructionsEnabled: boolean;
  /** @deprecated legacy, migration only. Project files are always read now. */
  projectClaudeInstructionsEnabled: boolean;
  subagentsEnabled: boolean;
  subagentMax: number;
  /** Opt-in conversations and explicit review for Mythra-managed crews. */
  managedSubagentV2?: boolean;
  /** Resolved from thread-local authority; absent in legacy settings. */
  subagentEngine?: SubagentEngine;
  /** Automatic sub-agents, or crews the user builds. Absent means automatic. */
  subagentCrewMode?: SubagentCrewMode;
  /** The crew new conversations start with in "My crews" mode. */
  defaultCrewId?: string;
  /** Resolved from thread-local authority: the conversation's crew and edits. */
  subagentCrewId?: string;
  subagentCrewEdit?: SubagentCrewEdit;
  nativeSubagentMax?: number;
  nativeSubagentOptions?: NativeSubagentOptions;
  /** Resolved own-context window; omission leaves provider defaults. */
  autoCompactTokens?: number;
  /** Move settled child conversations to Archived after their parent ends. */
  autoArchiveSubagentThreads: boolean;
  /**
   * App-wide automatic parent follow-ups per authorization; null means no count
   * limit. Absent in older settings, which keep the default of eight.
   */
  parentFollowUpLimit?: number | null;
  /** Cross-provider delegation. Absent in settings written before 1.5. */
  childAgents: ChildAgentSettings;
  /** Reusable crew configurations. Absent in settings written before presets existed. */
  childAgentPresets: ChildAgentPreset[];
  /** Global model notes for Mythra-managed parents. Absent in older settings. */
  subagentModelGuidance?: SubagentModelGuidance[];
  /**
   * OpenRouter model IDs Mythra Code sub-agents may use, chosen by the user.
   * OpenRouter bills per token, so it is never offered to sub-agents unless
   * this list has entries, and a spawn may only name one of them.
   */
  subagentOpenRouterModels?: string[];
  reasoningEffort: ReasoningEffort;
  ultra: boolean;
  serviceTier: string | null;
  theme: ThemeId;
  /** Custom-theme animations. Absent before custom themes: on. */
  themeMotion?: ThemeMotionSetting;
  /** Pause custom-theme animations while the window is in the background. Absent: on. */
  themePauseInBackground?: boolean;
  /** Theme tools in every conversation. Absent: on. */
  customThemeTools?: boolean;
  /** "Let models run your project and checks": project control tools in root project conversations. Absent: on. */
  projectControlTools?: boolean;
  /** "Load web images automatically" for https images in chat. Off, each waits for a click. Absent: on. */
  autoLoadWebImages?: boolean;
  /** "Let models see theme previews". Images contain sample content and go to the model's provider. Absent means on. */
  customThemeScreenshots?: boolean;
  /** Last model chosen for "Design a theme with AI". */
  themeDesignerProvider?: Provider;
  themeDesignerModel?: string;
  /** Visual style of the reasoning-effort sliders. Absent before 1.8.5. */
  effortSlider: EffortSliderStyle;
  /** Typeface for chat prose and the composer. Absent before the font selector shipped. */
  chatFont: ChatFont;
  /**
   * Default action of the composer's button (and Enter) while a turn is
   * running: queue a follow-up or steer the active turn. Holding Ctrl uses
   * the other one for that send. Absent: "queue".
   */
  followUpDefault?: FollowUpMode;
  /** App-wide Escape shortcut; missing legacy values default off. */
  escapeStopsRun: boolean;
  /** Confirm deliberate Max reasoning selections. Missing legacy values default on. */
  warnOnMaxReasoning: boolean;
  notificationsEnabled: boolean;
  /** Opt-in Git initialization when a new thread starts in a project without Git. */
  automaticGitInitialization: boolean;
  /** Opt-in OpenAI Luna naming for new threads, regardless of their provider. */
  automaticThreadTitles: boolean;
  threadTitleProvider: Provider;
  /** Empty means automatically choose an available Luna model for OpenAI. */
  threadTitleModel: string;
  terminalScrollback: number;
  /** Deadline for newly launched app terminal commands, in minutes. Zero disables it. */
  terminalTimeoutMinutes: number;
  uiScale: number;
  /** Direction provider quota percentages are shown in. Absent before 1.7.6. */
  usageDisplay: UsageDisplayMode;
  /** Voice input provider and models. Absent before voice input existed. */
  transcription?: TranscriptionSettings;
}
