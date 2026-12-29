// Engine, providers, settings (protocol.md §5.2).
import { z } from "zod";
import { HostId, ThreadId } from "../ids.ts";
import { AccessLevel, Billing, BillingChoice, Count, ProviderId, Rev } from "../primitives.ts";
import { AccountId, AccountName, AccountRecord, SignInRun } from "./accounts.ts";

export const EngineState = z.enum(["ready", "draining", "stopping"]);

export const EngineStatus = z.object({
  hostId: HostId,
  hostName: z.string(),
  version: z.string(),
  instanceId: z.string(),
  protocol: z.int(),
  state: EngineState,
  background: z.boolean(),
  dispatch: z.enum(["open", "draining", "diskFull"]),
  disk: z.object({
    dataBytes: Count,
    worktreeBytes: Count,
    snapshotRefBytes: Count.optional(),
    freeBytes: Count,
  }),
  clients: Count,
  activeTurns: Count,
  activeRunSessions: Count,
});
export type EngineStatus = z.infer<typeof EngineStatus>;

export const AuthSource = z.object({
  billing: Billing,
  label: z.string(),
  fingerprint: z.string(),
});
export type AuthSource = z.infer<typeof AuthSource>;

/**
 * What holds a permission mode to its level, so clients can say what it allows without knowing the
 * provider. `osSandbox`: the agent's commands run in an OS sandbox that can read most of the disk;
 * a mode that writes can write only in the thread's checkout, its Git data and the user's temp
 * folder. `approvalOnly`: only the agent's permission check, so a command the user allows runs with
 * the user's full access. `none`: nothing; the agent can do anything the user's account can.
 */
export const ModeEnforcement = z.enum(["osSandbox", "approvalOnly", "none"]);
export type ModeEnforcement = z.infer<typeof ModeEnforcement>;

export const PermissionMode = z.object({
  id: z.string(),
  label: z.string(),
  level: AccessLevel,
  /** Absent from older engines and from adapters that don't say: clients claim nothing then. */
  enforcement: ModeEnforcement.optional(),
});
export type PermissionMode = z.infer<typeof PermissionMode>;

export const Capabilities = z.object({
  steer: z.boolean(),
  interrupt: z.boolean(),
  resume: z.boolean(),
  approvals: z.boolean(),
  questions: z.boolean(),
  images: z.boolean(),
  permissionModes: z.array(PermissionMode),
  efforts: z.array(z.string()).nullable(),
  mythraTools: z.boolean(),
  /**
   * Its agents ask the user through Mythra's `mythra_ask`: the provider's own question tool is
   * missing, or can't take every kind of answer. Absent: they ask through the provider's own.
   */
  mythraAsk: z.boolean().optional(),
  nativeSubagents: z.boolean(),
  skills: z.enum(["native", "injected", "none"]),
  /**
   * The provider reports the prepaid credits left on the key it bills (M3.34): the Usage page shows
   * its `ProviderCredits`. Absent: it reports none.
   */
  credits: z.boolean().optional(),
  /** Mythra can start the provider's own sign-in (`accounts.signIn`), whoever pays. Absent: no. */
  signIn: z.boolean().optional(),
});
export type Capabilities = z.infer<typeof Capabilities>;

export const ProviderKeyInfo = z.object({
  /** What the key is called ("OpenRouter API key"). */
  label: z.string().min(1),
  saved: z.boolean(),
  /** Where the user makes one. */
  getKeyUrl: z.url({ protocol: /^https$/ }).optional(),
  /** Shown beside the key: who else uses it, and what saving or removing it changes. */
  note: z.string().optional(),
  /** The provider refused the saved key (it answered 401 or 403): the user has to replace it. */
  rejected: z.boolean().optional(),
});
export type ProviderKeyInfo = z.infer<typeof ProviderKeyInfo>;

/**
 * A provider that can bill either the user's own sign-in or an API key (Claude, Codex;
 * decisions/0011). Settings offers the two, `settings.providers.<id>.billing` keeps the choice, and
 * it applies to sessions opened after it: a running turn keeps the billing it started with.
 */
export const BillingOptions = z.object({
  /** What new sessions bill. */
  selected: BillingChoice,
  /** The sign-in choice in the provider's own words ("Your Claude sign-in"). */
  signInLabel: z.string().min(1),
});
export type BillingOptions = z.infer<typeof BillingOptions>;

const ProviderStatus = z.enum([
  "ready",
  "notInstalled",
  "tooOld",
  "signedOut",
  "billingAmbiguous",
  "needsSetup",
  "error",
]);

/** One sign-in of a provider, as the engine last detected it (decisions/0013, M3.38). */
export const ProviderAccount = z.object({
  id: AccountId,
  /** "Work", "Personal": the user's name for it. */
  name: z.string().min(1),
  /** The user's own sign-in (`~/.claude`, `~/.codex`). */
  main: z.boolean(),
  /** New threads of this provider use it. */
  default: z.boolean(),
  /** As `ProviderInfo.status`, for this account's sign-in. */
  status: ProviderStatus,
  auth: AuthSource,
  /**
   * The address the provider says this sign-in belongs to, from its own account info. Shown to the
   * user only; the engine never logs it.
   */
  email: z.string().optional(),
  error: z.string().optional(),
});
export type ProviderAccount = z.infer<typeof ProviderAccount>;

export const ProviderInfo = z.object({
  id: ProviderId,
  /**
   * The provider's product name as its adapter reports it ("Claude Code", "Codex"). Clients show
   * this, never a name derived from `id`. Optional on the wire only for older engines.
   */
  displayName: z.string().min(1).optional(),
  /**
   * Which bundled logo a client draws ("claude", "codex"). A key the client doesn't know, or none,
   * gets a neutral mark. It names artwork, not a provider: clients still read capabilities.
   */
  logo: z.string().min(1).optional(),
  /** `needsSetup`: nothing is broken; the provider needs something from the user first (a key). */
  status: ProviderStatus,
  version: z.string().optional(),
  minVersion: z.string(),
  binaryPath: z.string().optional(),
  auth: AuthSource,
  isolated: z.boolean(),
  capabilities: Capabilities,
  error: z.string().optional(),
  /**
   * Present when the provider runs on an API key Mythra keeps in the OS keychain (OpenRouter), or can
   * (`billingOptions`): what Settings needs to add, replace or remove it with `providers.setKey`
   * and `providers.clearKey`. Never the key itself.
   */
  apiKey: ProviderKeyInfo.optional(),
  /** Present when the user chooses who pays: their sign-in or the API key above. */
  billingOptions: BillingOptions.optional(),
  /**
   * Present when the provider can run more than one sign-in (M3.38): the user's own first, then
   * the extra ones in the order they were added. `status` and `auth` above are the first one's.
   */
  accounts: z.array(ProviderAccount).optional(),
  /** The sign-ins the user started, at most one per account. Absent: none. */
  signIns: z.array(SignInRun).optional(),
});
export type ProviderInfo = z.infer<typeof ProviderInfo>;

export const ModelInfo = z.object({
  id: z.string(),
  provider: ProviderId,
  label: z.string(),
  efforts: z.array(z.string()).optional(),
  default: z.boolean().optional(),
  contextWindow: Count.optional(),
  pricingKey: z.string().optional(),
  /** The installed program runs it but doesn't list it yet. If it's refused, the turn fails saying so. */
  unlisted: z.boolean().optional(),
});
export type ModelInfo = z.infer<typeof ModelInfo>;

const ProviderSettings = z.object({
  isolated: z.boolean(),
  /**
   * Who pays for new sessions of a provider with `billingOptions`. Absent: the user's sign-in.
   * A running turn keeps the billing it started with.
   */
  billing: BillingChoice.optional(),
  defaultModel: z.string().optional(),
  defaultEffort: z.string().optional(),
  defaultPermissionMode: z.string().optional(),
  /**
   * Extra sign-ins (M3.38), changed only by the `accounts.*` commands, never by `settings.update`.
   * The user's own sign-in isn't listed: it is always there.
   */
  accounts: z.array(AccountRecord).optional(),
  /** The user's name for their own sign-in. Absent: "Main". */
  mainAccountName: AccountName.optional(),
  /** The account new threads use. Absent: the user's own sign-in. */
  defaultAccount: AccountId.optional(),
});
/** What `settings.update` may change in a provider's settings: not its accounts. */
const ProviderSettingsPatch = ProviderSettings.omit({
  accounts: true,
  mainAccountName: true,
  defaultAccount: true,
}).partial();

/**
 * Generated thread titles (M3.22, decisions/0007). `provider` null: automatic, so the engine picks
 * from what's ready (`titles.models`' `automatic`) and writes none when that's nothing
 * (decisions/0017, 9). A provider with `model` null: its cheapest model. `enabled` false is always
 * the user's choice. Absent (older stored settings) = `DEFAULT_TITLE_SETTINGS`.
 */
export const TitleSettings = z.object({
  enabled: z.boolean(),
  provider: ProviderId.nullable(),
  model: z.string().min(1).nullable(),
});
export type TitleSettings = z.infer<typeof TitleSettings>;
export const DEFAULT_TITLE_SETTINGS: TitleSettings = { enabled: true, provider: null, model: null };

/**
 * "When I close the window" (M3.23, decisions/0007): quit the app and the engine, or keep running
 * in the tray. Read by the desktop shell from the `settings` topic. Absent = `quit`.
 */
export const WindowCloseBehavior = z.enum(["quit", "tray"]);
export type WindowCloseBehavior = z.infer<typeof WindowCloseBehavior>;
export const DEFAULT_WINDOW_CLOSE: WindowCloseBehavior = "quit";

/**
 * The longest sub-agent guidance Settings keeps (M3.24), in characters: a few paragraphs, so the
 * instructions block it becomes stays inside a provider's per-block limit (Codex: 4,000 bytes).
 */
export const SUBAGENT_GUIDANCE_MAX = 2_000;
/**
 * "How and when to use other models as sub-agents" (M3.24, decisions/0008): added to the
 * instructions of every agent that can delegate. Empty = none. Absent (older stored settings) = "".
 */
export const SubagentGuidance = z.string().max(SUBAGENT_GUIDANCE_MAX);

/** The most sub-agents at work at once (M7.8 I6); null is no limit. */
const MostAtOnce = z.int().min(1).nullable();
/**
 * How many sub-agents work at the same time (decisions/0022): for one thread, and on this computer
 * across all threads. The engine enforces both: more than that wait, and start as others finish.
 */
export const SubagentsAtOnce = z.object({ perThread: MostAtOnce, machine: MostAtOnce });
export type SubagentsAtOnce = z.infer<typeof SubagentsAtOnce>;
export const DEFAULT_SUBAGENTS_AT_ONCE: SubagentsAtOnce = { perThread: 6, machine: 12 };

/**
 * How plan limits, spending limits and credits read (M3.37): what's left ("62% left", "$0.09 left
 * of $0.55") or what's used ("38% used", "$0.46 of $0.55 used"). Bars fill to match; warnings
 * follow the real use either way. Absent (older stored settings) = `remaining`.
 */
export const UsageShow = z.enum(["remaining", "used"]);
export type UsageShow = z.infer<typeof UsageShow>;
export const DEFAULT_USAGE_SHOW: UsageShow = "remaining";

/**
 * The figure the user pinned to the sidebar's Usage row (decisions/0017, F2; 0025): a plan limit's
 * entity id ("claude:5h", "codex@acc_1:weekly"), `credits/<provider>` for the credits left on that
 * provider's key, or `apiSpend` for what API keys were billed today. A limit's id always has a colon
 * and the other two never do, so none can be taken for another. Null or absent: none, so the row
 * switches automatically; it does too while the pinned one isn't reported, and the pin stays.
 */
export const UsagePin = z.string().min(1).max(200);
export const API_SPEND_PIN = "apiSpend";
export const creditsPin = (provider: string) => `credits/${provider}`;

/** At most this many threads pinned in the Inbox, and this many put in an order by hand. */
export const INBOX_PINS_MAX = 50;
export const INBOX_ORDER_MAX = 200;
/**
 * How the user arranged their Inbox (M4.6, product.md §2.8), by thread: `pinned` stay on top, in this
 * order; `order` holds the threads they moved, which come first in their sections, in this order.
 * Everything else follows the default order.
 */
export const InboxSettings = z.object({
  pinned: z.array(ThreadId).max(INBOX_PINS_MAX),
  order: z.array(ThreadId).max(INBOX_ORDER_MAX),
});
export type InboxSettings = z.infer<typeof InboxSettings>;
export const DEFAULT_INBOX_SETTINGS: InboxSettings = { pinned: [], order: [] };

/** At most this many starred models. */
export const FAVORITE_MODELS_MAX = 100;
/**
 * A model the user starred in the model picker (decisions/0017). Kept when its provider stops
 * offering it, so a client checks it against the provider's list before offering it.
 */
export const FavoriteModel = z.object({ provider: ProviderId, model: z.string().min(1) });
export type FavoriteModel = z.infer<typeof FavoriteModel>;

/** An effort as a provider names it ("medium", "xhigh"). */
const EffortLevel = z.string().min(1).max(40);

/** The first-run setup's steps, in order (decisions/0019 G12). */
export const ONBOARDING_STEPS = ["welcome", "agents", "github", "project", "look", "tour"] as const;
export const OnboardingStep = z.enum(ONBOARDING_STEPS);
export type OnboardingStep = z.infer<typeof OnboardingStep>;
/**
 * Where the user is in the first-run setup. `active`: it opens with the app, on `step`. `later`:
 * they left it and may go on from `step`. `finished` is for good: no patch opens it again.
 */
export const OnboardingState = z.object({
  state: z.enum(["active", "later", "finished"]),
  step: OnboardingStep,
  /** They used Mythra before it had this setup (1.x, or an older 2.0). The engine's to say. */
  returning: z.boolean().optional(),
});
export type OnboardingState = z.infer<typeof OnboardingState>;

const VoiceProvider = z.enum(["openai", "openrouter"]);
export const VoiceProviderId = VoiceProvider;

const settingsShape = {
  providers: z.partialRecord(ProviderId, ProviderSettings),
  engine: z.object({ keepRunningInBackground: z.boolean(), idleExitMinutes: z.literal(10) }),
  editor: z.object({ command: z.string().optional() }),
  terminal: z.object({ shell: z.string().optional() }),
  voice: z.object({
    provider: VoiceProvider.optional(),
    model: z.string().optional(),
    pushToTalkKey: z.string().optional(),
  }),
  relay: z.object({ hintDismissed: z.boolean() }),
  /** `diskBudgetBytes`: what Mythra's folders may take before it warns (M4.6). Absent = no budget. */
  worktrees: z.object({ root: z.string(), diskBudgetBytes: Count.optional() }),
  /** [M6] */
  remote: z.object({ hosts: z.array(z.string()), origins: z.array(z.string()) }),
  /** Native notifications from the desktop shell (M2.12). Absent (older stored settings) = on. */
  notifications: z.object({ enabled: z.boolean() }).optional(),
  /** Generated thread titles (M3.22). Absent (older stored settings) = on, automatic model. */
  titles: TitleSettings.optional(),
  /** The desktop window (M3.23). Absent (older stored settings) = quit on close. */
  window: z.object({ onClose: WindowCloseBehavior }).optional(),
  /** Sub-agent guidance (M3.24). Absent (older stored settings) = none. */
  subagentGuidance: SubagentGuidance.optional(),
  /** Absent (older stored settings) = `DEFAULT_SUBAGENTS_AT_ONCE`. */
  subagentsAtOnce: SubagentsAtOnce.optional(),
  /** Limits read as remaining or used (M3.37). Absent (older stored settings) = remaining. */
  usage: z.object({ show: UsageShow, pinned: UsagePin.nullable().optional() }).optional(),
  /** Pins and order in the Inbox (M4.6). Absent (older stored settings) = the default order. */
  inbox: InboxSettings.optional(),
  /**
   * Starred models, in the user's order (M7.8 F3, F13): the first one whose provider is ready is the
   * default for new threads. Absent (older stored settings) = none.
   */
  favoriteModels: z.array(FavoriteModel).max(FAVORITE_MODELS_MAX).optional(),
  /** The effort new threads start with (M7.8 F14, `startingEffort`). Absent = `DEFAULT_EFFORT`. */
  defaultEffort: EffortLevel.optional(),
  /**
   * The first-run setup, which everyone gets once. The engine starts it for a new data folder and
   * for one from before it; absent = an engine that doesn't have it.
   */
  onboarding: OnboardingState.optional(),
};

export const Settings = z.object({ rev: Rev, ...settingsShape });
export type Settings = z.infer<typeof Settings>;

/** `DeepPartial<Omit<Settings, "rev">>`, written out so every level is partial. */
export const SettingsPatch = z
  .object({
    providers: z.partialRecord(ProviderId, ProviderSettingsPatch),
    engine: settingsShape.engine.partial(),
    editor: settingsShape.editor.partial(),
    terminal: settingsShape.terminal.partial(),
    voice: settingsShape.voice.partial(),
    relay: settingsShape.relay.partial(),
    /** `diskBudgetBytes` null: no budget any more. */
    worktrees: z.object({ root: z.string(), diskBudgetBytes: Count.nullable() }).partial(),
    remote: settingsShape.remote.partial(),
    notifications: z.object({ enabled: z.boolean() }).partial(),
    titles: TitleSettings.partial(),
    window: z.object({ onClose: WindowCloseBehavior }).partial(),
    subagentGuidance: SubagentGuidance,
    subagentsAtOnce: SubagentsAtOnce.partial(),
    usage: z.object({ show: UsageShow, pinned: UsagePin.nullable() }).partial(),
    /** Each list replaces the stored one. */
    inbox: InboxSettings.partial(),
    /** Replaces the stored list. */
    favoriteModels: z.array(FavoriteModel).max(FAVORITE_MODELS_MAX),
    defaultEffort: EffortLevel,
    onboarding: OnboardingState.omit({ returning: true }).partial(),
  })
  .partial();
export type SettingsPatch = z.infer<typeof SettingsPatch>;
