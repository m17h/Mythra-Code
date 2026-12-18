import type { SettingsSection } from "../../types";
import { SETTINGS_PANE_ICONS } from "../settingsPaneIcons";
import { searchWords } from "../../lib/searchMatch";

/**
 * The Settings map (05 P2): fourteen pages in five groups, all visible.
 *
 * Every destination is a page in this list or a sub-page of one (with a
 * breadcrumb). The old pane ids (`SettingsSection` plus "pricing") still open
 * something sensible through `resolveSettingsTarget`, so deep links from the
 * palette, the app menu, Rust messages and older code keep working.
 *
 * The "Connections" group and the Devices, Models & accounts, Voice input and
 * Updates labels are quoted by Rust and by remote pairing messages ("Settings
 * → Connections → Devices"); keep them exactly as they are.
 */
export type SettingsPage =
  | "general" | "appearance" | "voice"
  | "models" | "prompts" | "agents" | "skills"
  | "projects" | "workflows"
  | "github" | "devices"
  | "usage" | "updates" | "system";

export type SettingsNavItem = {
  id: SettingsPage;
  label: string;
  icon: (typeof SETTINGS_PANE_ICONS)[keyof typeof SETTINGS_PANE_ICONS];
  /** The page description under its title. One sentence. */
  detail: string;
  /** Words people search for that aren't in any row label on the page. */
  keywords: string;
  /** Pages with data tables use the wide column. */
  wide?: boolean;
};

export const SETTINGS_NAV: ReadonlyArray<{ group: string; items: ReadonlyArray<SettingsNavItem> }> = [
  {
    group: "App",
    items: [
      { id: "general", label: "General", icon: SETTINGS_PANE_ICONS.general, detail: "How Mythra Code behaves day to day.", keywords: "general behavior behaviour help" },
      { id: "appearance", label: "Appearance", icon: SETTINGS_PANE_ICONS.appearance, detail: "Theme, size and fonts.", keywords: "appearance look dark light colour color scheme" },
      { id: "voice", label: "Voice input", icon: SETTINGS_PANE_ICONS.voice, detail: "Dictate into the message box with its own transcription key.", keywords: "voice dictation microphone mic speech" },
    ],
  },
  {
    group: "AI",
    items: [
      { id: "models", label: "Models & accounts", icon: SETTINGS_PANE_ICONS.models, detail: "Connect accounts and choose what new threads start with.", keywords: "model provider account sign in login api key" },
      { id: "prompts", label: "Instructions & memory", icon: SETTINGS_PANE_ICONS.prompts, detail: "What every agent knows before your message.", keywords: "instructions prompt system memory learning agents.md claude.md" },
      { id: "agents", label: "Sub-agents", icon: SETTINGS_PANE_ICONS.agents, detail: "How agents hand parts of the work to helper agents.", keywords: "sub-agent subagent child agent delegate parallel" },
      { id: "skills", label: "Skills & MCP", icon: SETTINGS_PANE_ICONS.skills, detail: "Skills, MCP servers and language tools that agents can use.", keywords: "skills mcp tools servers language servers lsp mcp & language servers" },
    ],
  },
  {
    group: "Projects",
    items: [
      { id: "projects", label: "Projects", icon: SETTINGS_PANE_ICONS.projects, detail: "Model permissions, Git setup and settings for each project.", keywords: "project folder override per-project" },
      { id: "workflows", label: "Automations", icon: SETTINGS_PANE_ICONS.workflows, detail: "Workflows, quick actions and schedules.", keywords: "automation workflow schedule action" },
    ],
  },
  {
    group: "Connections",
    items: [
      { id: "github", label: "GitHub", icon: SETTINGS_PANE_ICONS.github, detail: "Your GitHub account, through the official GitHub CLI.", keywords: "github gh account clone" },
      { id: "devices", label: "Devices", icon: SETTINGS_PANE_ICONS.devices, detail: "Use this computer from your others on the same network, or the other way round. Both computers need Mythra Code open.", keywords: "devices remote pair lan nearby" },
    ],
  },
  {
    group: "System",
    items: [
      { id: "usage", label: "Usage", icon: SETTINGS_PANE_ICONS.usage, detail: "Usage on this device, plan limits and model prices.", keywords: "usage spending quota limit cost price pricing", wide: true },
      { id: "updates", label: "Updates", icon: SETTINGS_PANE_ICONS.updates, detail: "Keep Mythra Code and the agent runtimes it uses up to date.", keywords: "update upgrade version release" },
      { id: "system", label: "Advanced", icon: SETTINGS_PANE_ICONS.system, detail: "Terminal limits, privacy records and diagnostics.", keywords: "advanced terminal privacy diagnostics" },
    ],
  },
];

export const SETTINGS_PAGES: ReadonlyMap<SettingsPage, SettingsNavItem> = new Map(
  SETTINGS_NAV.flatMap((section) => section.items.map((item) => [item.id, item] as const)),
);

export const SETTINGS_PAGE_ORDER: readonly SettingsPage[] = SETTINGS_NAV.flatMap((section) => section.items.map((item) => item.id));

export type UsageTab = "spending" | "limits" | "prices";

/** Where an old pane id (or "pricing") lands. */
export type SettingsTarget = { page: SettingsPage; sub?: string; anchor?: string; usageTab?: UsageTab };

/** What `openSettings` takes: a section, or a Usage tab ("pricing", "limits"). */
export type SettingsOpenTarget = SettingsSection | "pricing" | "limits";

export function resolveSettingsTarget(section: SettingsOpenTarget): SettingsTarget {
  switch (section) {
    case "memory": return { page: "prompts", anchor: "prompts-memory" };
    case "tools": return { page: "skills", anchor: "skills-mcp" };
    case "scheduled-tasks": return { page: "workflows", sub: "schedules" };
    case "pricing": return { page: "usage", usageTab: "prices" };
    case "limits": return { page: "usage", usageTab: "limits" };
    case "usage": return { page: "usage", usageTab: "spending" };
    default: return { page: section };
  }
}

/**
 * Builds a Settings deep link: the section to open plus, optionally, a row or
 * anchor to land on. `openSettings(...settingsPath("agents", "agents.crews"))`.
 */
export function settingsPath(section: SettingsSection, row?: string): [SettingsSection, { row: string } | undefined] {
  return [section, row ? { row } : undefined];
}

/**
 * One searchable setting. The id is stable (deep links use it) and is also
 * the `data-settings-row` of the row that renders it, which is how search
 * shows the real, live row in its results. `sub` names the sub-page the row
 * lives on, if any.
 */
export type SettingsRowEntry = {
  id: string;
  page: SettingsPage;
  label: string;
  keywords?: string;
  sub?: string;
  /** Usage only: the tab the row is on. */
  usageTab?: UsageTab;
  /** Opens this account's sub-page on arrival. */
  accountProvider?: "openai" | "claude" | "cursor" | "openrouter" | "lmstudio" | "openai_custom";
};

/**
 * The search index, colocated with the page map so a renamed label shows up
 * in the same diff as the row it names. Order is page order, then row order.
 */
export const SETTINGS_ROWS: ReadonlyArray<SettingsRowEntry> = [
  // General
  { id: "general.escape-stops-the-active-run", page: "general", label: "Escape stops the active run", keywords: "esc keyboard shortcut cancel" },
  { id: "general.load-web-images", page: "general", label: "Load web images automatically", keywords: "images privacy click web pictures" },
  { id: "general.desktop-notifications", page: "general", label: "Desktop notifications", keywords: "notify alert" },
  { id: "general.status-in-the-menu-bar", page: "general", label: "Status in the menu bar", keywords: "tray menu bar notification area icon running background hide close quit" },
  { id: "general.keep-running", page: "general", label: "Keep running when I close the window", keywords: "tray background close hide quit" },
  { id: "general.automatic-thread-titles", page: "general", sub: "titles", label: "Automatic thread titles", keywords: "name rename title luna model provider" },
  { id: "general.guided-setup", page: "general", label: "Guided setup", keywords: "onboarding tour getting started help welcome" },
  { id: "general.keyboard-shortcuts", page: "general", label: "Keyboard shortcuts", keywords: "keys hotkeys keyboard cheat sheet help" },
  // Appearance
  { id: "appearance.theme", page: "appearance", label: "Theme", keywords: "dark light colour color appearance mythra legacy orange cyan kiwi synthwave atari daylight" },
  { id: "appearance.custom-themes", page: "appearance", label: "Custom themes", keywords: "custom theme ai design animated background aurora generate create library" },
  { id: "appearance.theme-animations", page: "appearance", label: "Theme animations", keywords: "motion animation pause reduce background" },
  { id: "appearance.theme-tools", page: "appearance", sub: "theme-tools", label: "Models can change themes", keywords: "model ai create change theme tools allow screenshots see the app previews" },
  { id: "appearance.app-scale", page: "appearance", label: "App scale", keywords: "zoom size interface text bigger smaller" },
  { id: "appearance.chat-font", page: "appearance", label: "Chat font", keywords: "font typeface serif mono custom fonts" },
  { id: "appearance.effort-slider", page: "appearance", label: "Effort slider", keywords: "reasoning slider style" },
  { id: "appearance.provider-logos", page: "appearance", label: "Provider logos", keywords: "logo icon mark openai codex claude anthropic cursor" },
  // Voice input
  { id: "voice.transcription", page: "voice", label: "Transcription", keywords: "voice dictation speech openai openrouter provider key model whisper transcribe" },
  // Models & accounts
  { id: "models.account.openai", page: "models", label: "OpenAI account", sub: "openai", accountProvider: "openai", keywords: "openai chatgpt codex api key billing subscription sign in sign out pay as you go accounts login connections" },
  { id: "models.account.claude", page: "models", label: "Claude account", sub: "claude", accountProvider: "claude", keywords: "anthropic claude code api key billing subscription console sign in" },
  { id: "models.account.cursor", page: "models", label: "Cursor account", sub: "cursor", accountProvider: "cursor", keywords: "cursor agent subscription sign in" },
  { id: "models.account.openrouter", page: "models", label: "OpenRouter API key", sub: "openrouter", accountProvider: "openrouter", keywords: "key token openrouter" },
  { id: "models.account.lmstudio", page: "models", label: "LM Studio local server", sub: "lmstudio", accountProvider: "lmstudio", keywords: "lm studio local url token server" },
  { id: "models.account.openai_custom", page: "models", label: "Experiential Labs", sub: "openai_custom", accountProvider: "openai_custom", keywords: "experiential gateway xpl custom api key base url endpoint server compatible model id" },
  { id: "models.default-provider", page: "models", label: "Default provider", keywords: "defaults for new threads provider" },
  { id: "models.default-model", page: "models", label: "Default model", keywords: "defaults for new threads model" },
  { id: "models.openai-speed", page: "models", label: "OpenAI speed", keywords: "service tier fast priority standard" },
  { id: "models.warn-before-using-max-reasoning", page: "models", label: "Warn before using Max reasoning", keywords: "reasoning effort warning" },
  // Instructions & memory
  { id: "prompts.global-instruction-files", page: "prompts", label: "Global instruction files", keywords: "system prompt global codex claude agents.md agents.override.md claude.md edit create" },
  { id: "prompts.what-the-agent-receives", page: "prompts", label: "What the agent receives", keywords: "project files claude.local.md imports memory layers" },
  { id: "memory.learned-preferences", page: "prompts", label: "Learned preferences", keywords: "memory learning history scope provider model experimental" },
  // Sub-agents
  { id: "agents.default-sub-agent-setup", page: "agents", label: "Max running at once", keywords: "default concurrency parallel limit how many at once simultaneous" },
  { id: "agents.how-chosen", page: "agents", label: "How sub-agents are chosen", keywords: "automatic my crews mode" },
  { id: "agents.crews", page: "agents", label: "Crews", sub: "crews", keywords: "crew crews preset presets manual roster team members" },
  { id: "agents.openrouter-models", page: "agents", label: "OpenRouter models", sub: "openrouter", keywords: "openrouter sub-agent subagent model allow list pay per token billing cost" },
  { id: "agents.when-to-use-each-model", page: "agents", label: "Model guidance", sub: "guidance", keywords: "model guidance notes parent preferences when to use each model" },
  { id: "agents.project-limits", page: "agents", label: "Per-project limits", sub: "limits", keywords: "project override defaults older threads switch" },
  { id: "agents.automatic-follow-ups", page: "agents", label: "Automatic follow-ups", keywords: "follow-up follow up followup limit unlimited continue resume review parent turns budget" },
  { id: "agents.archive-sub-agent-threads-automatically", page: "agents", label: "Archive sub-agent threads automatically", keywords: "cleanup archive" },
  { id: "agents.custom-agents", page: "agents", label: "Custom agents", sub: "custom", keywords: "specialist instructions profiles" },
  { id: "agents.preview-features", page: "agents", label: "Mythra Code sub-agents V2", keywords: "preview features conversation steering messaging" },
  // Skills & MCP
  { id: "skills.your-skills", page: "skills", label: "Skills", keywords: "skill list enable disable edit rename import folder markdown library" },
  { id: "tools.mcp-servers", page: "skills", label: "MCP servers", keywords: "mcp server stdio http model context protocol integration add" },
  { id: "tools.language-tools", page: "skills", label: "Language tools", keywords: "lsp language server install automatic setup mcp & language servers" },
  // Projects
  { id: "projects.project-tools", page: "projects", label: "Let models run your project and checks", keywords: "model permissions ai run button checks worktree git status project controls allow pull requests" },
  { id: "projects.set-up-git-automatically", page: "projects", label: "Set up Git automatically", keywords: "git init initialize repository" },
  { id: "projects.project-overrides", page: "projects", label: "Project settings", keywords: "per-project overrides defaults provider model theme font export import copy share" },
  // Automations
  { id: "workflows.agent-workflows", page: "workflows", label: "Workflows", keywords: "workflow recipe steps library pipeline" },
  { id: "workflows.quick-actions", page: "workflows", label: "Quick actions", keywords: "action command button project" },
  { id: "scheduled-tasks.scheduled-tasks", page: "workflows", sub: "schedules", label: "Schedules", keywords: "scheduled tasks schedule cron timer interval recurring unattended background reminder" },
  // GitHub
  { id: "github.github-account", page: "github", label: "GitHub account", keywords: "sign in login gh cli" },
  { id: "github.clone-a-repository", page: "github", label: "Clone a repository", keywords: "clone repo download" },
  // Devices
  { id: "devices.let-my-other-computers-use-this-one", page: "devices", label: "Let my other computers use this one", keywords: "remote host lan local network turn on allow access nearby name" },
  { id: "devices.use-another-computer", page: "devices", label: "Use another computer", keywords: "request access pair nearby code approve allow decline paired" },
  // Usage
  { id: "usage.read-limits-as", page: "usage", usageTab: "limits", label: "Read limits as", keywords: "quota display remaining consumed percentage used" },
  { id: "usage.prices", page: "usage", usageTab: "prices", label: "Model prices", keywords: "pricing price rate api list per million token input output cache" },
  // Updates
  { id: "updates.mythra-code", page: "updates", label: "Mythra Code version", keywords: "update upgrade version release restart" },
  { id: "updates.runtime.claude", page: "updates", label: "Claude Code runtime", keywords: "agent runtimes claude code cli update install developer version" },
  { id: "updates.runtime.codex", page: "updates", label: "Codex CLI runtime", keywords: "agent runtimes codex cli update install developer version" },
  // Advanced
  { id: "system.terminal-history", page: "system", label: "Terminal history", keywords: "terminal scrollback memory buffer" },
  { id: "system.stop-long-running-commands-after", page: "system", label: "Stop long-running commands", keywords: "terminal timeout minutes limit dev server local server" },
  { id: "system.record-last-turn-instructions", page: "system", label: "Record last-turn instructions", keywords: "privacy instruction records receipts context history" },
  { id: "system.delete-instruction-records", page: "system", label: "Delete instruction records", keywords: "privacy instruction records delete remove" },
  { id: "system.export-a-diagnostic-bundle", page: "system", label: "Export a diagnostic bundle", keywords: "diagnostics logs support" },
  { id: "system.performance-overlay", page: "system", label: "Performance overlay", keywords: "fps frame rate memory heap debug" },
];

/** Every typed word lands somewhere in the label, keywords or page name. */
export function searchSettingsRows(query: string): SettingsRowEntry[] {
  const terms = searchWords(query);
  if (!terms.length) return [];
  const hits = SETTINGS_ROWS.filter((row) => {
    const page = SETTINGS_PAGES.get(row.page);
    const words = searchWords(`${row.label} ${row.keywords ?? ""} ${page?.label ?? ""}`);
    return terms.every((term) => words.some((word) => word.startsWith(term) || (term.length > 2 && word.includes(term))));
  });
  // Rows whose own label answers the query lead their page.
  const rank = (row: SettingsRowEntry) => {
    const label = searchWords(row.label);
    return terms.every((term) => label.some((word) => word.startsWith(term))) ? 0 : 1;
  };
  return hits.map((row, index) => ({ row, index })).sort((a, b) => {
    const pageA = SETTINGS_PAGE_ORDER.indexOf(a.row.page);
    const pageB = SETTINGS_PAGE_ORDER.indexOf(b.row.page);
    return pageA - pageB || rank(a.row) - rank(b.row) || a.index - b.index;
  }).map(({ row }) => row);
}
