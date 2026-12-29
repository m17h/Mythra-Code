// Provider sessions, and what the engine adds to them (Relay context, Mythra's `/mcp` tools).
import type {
  AccessLevel,
  AgentContextLayer,
  AgentContextSkill,
  BillingChoice,
  ContextPreview,
  FollowUpPolicy,
  ModelInfo,
  ProviderId,
  ProviderInfo,
  SignInRun,
  SubagentLimits,
  ThreadId,
} from "@mythra/protocol";
import type {
  CreditsReport,
  InstalledProgram,
  LimitsReport,
  McpServerConfig,
  ProviderSession,
  SessionEvent,
  SignIn,
} from "@mythra/provider-kit";
import type { AccountLists } from "../provider-accounts.ts";
import type { VerifiedProcess } from "./basics.ts";

export interface OpenSessionRequest {
  /**
   * Absent for a session outside any thread (the Find run command's read-only pass): nothing that
   * belongs to a thread, such as Mythra's agent tools, is injected into it.
   */
  threadId?: ThreadId;
  provider: ProviderId;
  model: string;
  effort: string | null;
  permissionMode: string;
  cwd: string;
  /** The provider-native session to resume; used only for resume, never as identity. */
  resumeSessionId?: string;
  /**
   * Who the session bills: the turn binding's billing, for a provider that offers a choice. Absent:
   * the user's current choice (`setBilling`). The adapter opens exactly this one or refuses.
   */
  billing?: BillingChoice;
  /** The runtime generation this session will carry. */
  generation: number;
  /** Mythra's `/mcp` server for this session (per-session bearer token in its headers). */
  mcpServers?: McpServerConfig[];
  /**
   * Blocks appended to the provider's instructions: Relay's injected layer (D1) and the
   * sub-agent tool guidance.
   */
  instructions?: string[];
  /** Skill folders the provider doesn't scan itself. */
  skillRoots?: string[];
  /**
   * A one-off session outside any thread that nobody will resume (generated titles, the Find run
   * command's pass): the provider keeps no history of it. Never with `resumeSessionId`.
   */
  ephemeral?: boolean;
  /** It may only read files (a second opinion): see `OpenOptions.readsOnly`. */
  readsOnly?: boolean;
  /** The sign-in it runs on (M3.38). Absent: the user's own. */
  account?: string;
  /**
   * The thread moved here from another of the provider's accounts (`Thread.carry`): with
   * `resumeSessionId`, the provider's transcript is copied over and resumed when it can be;
   * otherwise, or when that resume fails, the session starts fresh with `briefing` added to its
   * instructions. Never with `ephemeral`.
   */
  carry?: { from: string; briefing: string };
  /**
   * The briefing `resumeSessionId` itself started from (an earlier `carry`), added to the
   * instructions when it's resumed: the agent keeps it, and the provider its prompt cache.
   */
  briefing?: string;
  /** What the user allowed for the session `resumeSessionId` names; never given to a new one. */
  sessionGrants?: readonly string[];
  onSessionEvent(e: SessionEvent): void;
}

export interface OpenedSession {
  session: ProviderSession;
  /** The provider's process, verified by pid + start time + exe path (lease quarantine, L7). */
  process?: VerifiedProcess;
  /** How a carried conversation arrived (`OpenSessionRequest.carry`). */
  carried?: "transcript" | "briefing";
  /** `resumeSessionId` was resumed. Absent when the provider had lost it: this session is new. */
  resumed?: true;
}

/** What a sign-in left behind, by a detection made after it ended. */
export interface SignedIn {
  /** The sign-in can be used: whoever pays now, this is about the sign-in alone. */
  ready: boolean;
  /** Tells two sign-ins apart (`AuthSource.fingerprint`); null while there's none. */
  fingerprint: string | null;
  /** The address or plan the provider gives for it, for the user to see only. */
  who?: string;
  /** Why it can't be used, in the provider's words. */
  problem?: string;
}

/** Signing in to a provider from Mythra, its own sign-in or an extra account (U2). */
export interface ProviderSignInsPort {
  /** Whether Mythra can sign this account in: false for one that isn't there. */
  supports(provider: ProviderId, accountId: string): boolean;
  /**
   * How to sign it in, in the environment its sessions run in, and the folder to do it from. Rejects with
   * a ProviderError when it can't.
   */
  prepare(provider: ProviderId, accountId: string): Promise<{ signIn: SignIn; cwd: string }>;
  /** The provider's idle processes that hold the sign-in before this one are let go of. */
  renewed(provider: ProviderId, accountId: string): Promise<void>;
  /** Detects the account again, and says what its sign-in is now. */
  check(provider: ProviderId, accountId: string): Promise<SignedIn>;
  /** What the last detection said about the account's sign-in. */
  current(provider: ProviderId, accountId: string): string | null;
  /** The runs clients see (`ProviderInfo.signIns`), from now on. */
  show(provider: ProviderId, runs: readonly SignInRun[]): void;
}

/** Extra sign-ins of the providers that can run more than one (M3.38, decisions/0013). */
export interface ProviderAccountsPort {
  /** Which accounts exist, their names and the default (Settings). Core sets them at start-up. */
  set(lists: AccountLists): void;
  supports(provider: ProviderId): boolean;
  /** Creates or refreshes an extra account's folder. */
  prepare(provider: ProviderId, accountId: string): void;
  /** Deletes an extra account's folder and nothing else, closing its idle sessions first. */
  remove(provider: ProviderId, accountId: string): Promise<void>;
  /** Deletes folders that no account names any more (a removal that failed earlier). */
  sweep(): Promise<void>;
  /** Detects the accounts of one provider again (all of them, or one). */
  refresh(provider: ProviderId, accountId?: string): Promise<void>;
  /** Whether a session's own transcript can move between this provider's accounts. */
  canCarry(provider: ProviderId): boolean;
  /** The account new threads of the provider use. */
  defaultOf(provider: ProviderId): string;
  nameOf(provider: ProviderId, accountId: string): string;
}

/** The programs providers run on, and updating them (Settings › Updates). */
export interface ProviderProgramsPort {
  /** Each program once: the provider it belongs to, its name, and every provider that runs on it. */
  list(): { provider: ProviderId; name: string; providers: ProviderId[] }[];
  /** Finds a provider's program again, with `startMs` for its start. Null: not installed. */
  inspect(provider: ProviderId, startMs?: number): Promise<InstalledProgram | null>;
  explain(provider: ProviderId, log: string): string | null;
  /** Its update said the new version is in place, before it exited. */
  finished(provider: ProviderId, log: string): boolean;
  /** Sessions open on these providers, one-off ones (a title, a second opinion) included. */
  openSessions(providers: readonly ProviderId[]): number;
  /**
   * Runs `fn` while nothing new starts on these providers: a session or a detection asked for
   * meanwhile waits for its end. `release`, once their sessions closed, ends their idle processes.
   */
  hold<T>(
    providers: readonly ProviderId[],
    fn: (release: () => Promise<void>) => Promise<T>,
  ): Promise<T>;
}

/** The installed providers, behind the adapter interface. The engine never names a provider. */
export interface ProviderPort {
  /** Status, auth source and capabilities as last detected; null when the provider is unknown. */
  info(provider: ProviderId): ProviderInfo | null;
  /**
   * Resolves once the first detection has ended (whatever it found). The port opens before
   * detection does, so a command that captures a binding waits for it instead of answering
   * PROVIDER_UNAVAILABLE for an installed provider.
   */
  whenDetected?(): Promise<void>;
  /** Opens (or resumes) a session. Throws a ProviderError with a definite code. */
  open(req: OpenSessionRequest): Promise<OpenedSession>;
  /**
   * The user's billing choices (`settings.providers.<id>.billing`), for detection and for sessions
   * opened without a binding. Core sets them at start-up and after every change.
   */
  setBilling?(choices: Partial<Record<ProviderId, BillingChoice>>): void;
  /** Re-runs passive detection, of one provider or all (a billing choice changed). */
  refresh?(provider?: ProviderId): Promise<void>;
  models?(provider: ProviderId): Promise<ModelInfo[]>;
  /** The providers that report their plan's limits. */
  limitProviders?(): ProviderId[];
  /** The least time between two reads of one sign-in, when the provider's take more than most. */
  limitsMinReadMs?(provider: ProviderId): number | undefined;
  /** Reads one sign-in's plan limits now (main when `account` is absent); null when it has none. */
  readLimits?(provider: ProviderId, account?: string): Promise<LimitsReport | null>;
  /** Limit pushes from every provider, with the account they came from; returns the unsubscribe. */
  onLimits?(
    listener: (provider: ProviderId, report: LimitsReport, account: string) => void,
  ): () => void;
  /** More than one sign-in per provider (M3.38). Absent: each provider has one. */
  accounts?: ProviderAccountsPort;
  /** Signing in from Mythra (U2). Absent: no provider can. */
  signIns?: ProviderSignInsPort;
  /** The programs behind the providers; absent when no adapter can update its own. */
  programs?: ProviderProgramsPort;
  /** The providers that report the prepaid credits left on their key (M3.34). */
  creditProviders?(): ProviderId[];
  /**
   * Reads one provider's credits now; null when it has no key to ask about. Throws when the provider
   * didn't answer with a number, so a failure is never shown as one.
   */
  readCredits?(provider: ProviderId): Promise<CreditsReport | null>;
}

/** What the engine adds to a provider session: only what the provider can't load itself (D1). */
export interface SessionContext {
  instructions: string[];
  skillRoots: string[];
  /**
   * Changes whenever the context does, native files included; a live session with another digest
   * is reopened, so an edited AGENTS.md or CLAUDE.md reaches the thread on its next run.
   */
  digest: string;
  /**
   * For "What this agent sees" (M3.6): every layer the provider gets, native files included, in
   * order. The injected ones carry the text that is in `instructions`.
   */
  layers?: Omit<AgentContextLayer, "change">[];
  skills?: Omit<AgentContextSkill, "change">[];
  injectedBytes?: number;
  problems?: ContextPreview["problems"];
}

/** Who a provider session is, when the engine opens it: what its `/mcp` credential binds. */
export interface AgentSessionProfile {
  threadId: ThreadId;
  provider: ProviderId;
  generation: number;
  /** Top level is 0. */
  depth: number;
  maxDepth: number;
  /** The thread's access level when the session opened: the ceiling for its children. */
  ceiling: AccessLevel;
  /** The thread is a chat (`Project.builtin`): no project tools (Run, checks, launched threads). */
  chat?: boolean;
  /** The provider's agents ask through `mythra_ask` (capability `mythraAsk`). */
  asks?: boolean;
}

/**
 * What a session gets from the `/mcp` server. `release` revokes its credential; `renew`, at each
 * turn's start, restarts its idle time, since the running provider keeps the one it opened with.
 */
export interface AgentSessionTools {
  mcpServers: McpServerConfig[];
  instructions: string[];
  renew?(): void;
  release(): void;
}

/** The engine's `/mcp` server (apps/engine). Null: the session opens without Mythra's tools. */
export interface AgentToolsPort {
  sessionOpening(p: AgentSessionProfile): AgentSessionTools | null;
  /**
   * What `sessionOpening` would hand a session with this profile, without minting a credential:
   * servers without headers. For "What this agent sees" before a session opens.
   */
  preview?(p: AgentSessionProfile): AgentToolsPreview | null;
}

/** A session's tools as "What this agent sees" shows them: no credential. */
export interface AgentToolsPreview {
  mcpServers: Omit<McpServerConfig, "headers">[];
  instructions: string[];
}

/**
 * Effective per-project agent settings (packages/project-config, decisions/0018): sub-agent limits and
 * follow-ups, from the user's own choices and the project's file.
 */
export interface AgentConfigPort {
  subagents(projectId: string): Promise<SubagentLimits>;
  /** The follow-up policy (M3.19); absent: the built-in defaults. */
  followUps?(projectId: string): Promise<FollowUpPolicy>;
}
