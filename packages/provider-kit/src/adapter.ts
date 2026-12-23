// The provider adapter interface (PLAN.md §2 "Provider layer"). One adapter per provider; one
// session per live provider conversation. The engine owns persistence, leases, timers and the
// lifecycle reducer; an adapter only translates between a provider and NormalizedEvents.
import type {
  AuthSource,
  BillingChoice,
  BillingOptions,
  BlobRef,
  ImageMime,
  ProviderInfo,
  ProviderKeyInfo,
} from "@mythra/protocol";
import type { AccountSupport } from "./accounts.ts";
import type { AdapterCapabilities } from "./capabilities.ts";
import type { CreditsReport } from "./credits.ts";
import type { NormalizedEvent, ProviderAnswer } from "./events.ts";
import type { LimitsListener, LimitsReport } from "./limits.ts";
import type { ProcessLauncher } from "./process/spawn.ts";
import type { FrameRecorder } from "./recorder.ts";

export { isProviderError, ProviderError, type ProviderErrorCode } from "./errors.ts";

// ── Detection and catalog ──────────────────────────────────────────────────────────────────────

export interface DetectContext {
  /** The engine's environment; adapters read it, never mutate it. */
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  homeDir: string;
  launcher: ProcessLauncher;
  signal?: AbortSignal;
  /**
   * The user's billing choice for this provider (settings), when it offers one (`billingOptions`).
   * Absent: the user's sign-in. Never inferred from the environment.
   */
  billing?: BillingChoice;
  /**
   * How long the program may take to answer `--version`, when the adapter's own limit is too short:
   * the first start after an update waits for the virus scanner. quirk: PLATFORM-049
   */
  startMs?: number;
}

/**
 * Passive detection: find the binary, read its version and auth source. It must never start MCP
 * servers, hooks, plugins or a model request (CLAUDE-063 is the Claude case).
 */
export interface DetectResult {
  status: ProviderInfo["status"];
  version?: string;
  binaryPath?: string;
  auth?: AuthSource;
  error?: string;
  /** For a provider that runs on a key Mythra keeps: whether one is saved. Never the key. */
  apiKey?: ProviderKeyInfo;
  /** For a provider that bills either the user's sign-in or that key: which one new sessions use. */
  billingOptions?: BillingOptions;
  /**
   * The address the provider's own account info gives for the sign-in (M3.38). Shown to the user
   * only, never logged.
   */
  email?: string;
}

/** A model as the provider lists it. The engine adds the provider id to build protocol ModelInfo. */
export interface ProviderModel {
  id: string;
  label: string;
  efforts?: string[];
  default?: boolean;
  contextWindow?: number;
  pricingKey?: string;
  /** The installed program runs it but is too old to list it; the adapter added it. */
  unlisted?: boolean;
}

// ── Sessions ───────────────────────────────────────────────────────────────────────────────────

export interface McpServerConfig {
  name: string;
  url: string;
  /** Secret headers (the per-session bearer token). Never logged, recorded or put on argv. */
  headers: Record<string, string>;
  toolTimeoutSec?: number;
  /** Tools to load eagerly rather than deferred. */
  alwaysLoad?: string[];
}

export interface OpenOptions {
  cwd: string;
  model: string;
  effort?: string | null;
  /** A provider-native permission mode id from `capabilities().permissionModes`. */
  permissionMode: string;
  /** The child environment, already built (see `buildProviderEnv`). */
  env: Record<string, string>;
  launcher: ProcessLauncher;
  /** Injected per `capabilities().mcp.injection`. */
  mcpServers?: McpServerConfig[];
  /** Appended per `capabilities().instructions`; each block within `maxBlockBytes`. */
  instructions?: string[];
  /** Skill folders the provider doesn't discover itself (relay's injected layer). */
  skillRoots?: string[];
  /**
   * A one-off session nobody will resume (a generated title, the Find run command's turn). The
   * provider keeps no history of it, so it never shows up in the user's own sessions or resume
   * list. Only on `open()`: a thread's session must persist, because resume reads it.
   */
  ephemeral?: boolean;
  /**
   * The session may read files and nothing else (a second opinion). `permissionMode` is a read-only
   * one already; the adapter also takes away every other tool and the settings the folder brings,
   * where the provider lets it.
   */
  readsOnly?: boolean;
  /**
   * Who this session bills, for a provider with `billingOptions`: the turn's binding, or the
   * user's current choice. The adapter opens exactly this one, checked before any user content, or
   * refuses; it never falls back to the other.
   */
  billing?: BillingChoice;
  /**
   * What the user allowed for the session being resumed (`ProviderSession.sessionGrants`, as its
   * last process left it), in the same permission mode. Only on `resume()`. The adapter restores
   * exactly that; what it can't restore is asked again.
   */
  sessionGrants?: readonly string[];
  /** Set when MYTHRA_RECORD=1: every raw frame in and out, scrubbed. */
  recorder?: FrameRecorder | null;
  /** Events outside any turn: process exit, account changes, work the provider starts itself. */
  onSessionEvent?: (e: SessionEvent) => void;
  signal?: AbortSignal;
}

export type SessionEvent =
  | { type: "exited"; code: number | null; signal: string | null; stderrTail: string }
  | { type: "accountChanged"; auth: AuthSource }
  /** Provider work no `send()` asked for (CLAUDE-019, CODEX-022); never attributed to a turn. */
  | { type: "unsolicited"; event: NormalizedEvent }
  | { type: "diagnostic"; message: string };

/**
 * What the running provider reported when the session opened, read before any user content. The
 * engine refuses to send if `auth.billing` doesn't match the thread's binding.
 */
export interface SessionInit {
  /** Provider-native session/thread id, used only for resume, never as identity. */
  sessionId: string;
  model: string;
  /** Version of the running process, which may differ from the file on disk. */
  version: string;
  auth: AuthSource;
  capabilities: AdapterCapabilities;
}

/**
 * An attached image, read and checked by the engine (the adapter never sees the blob store): the
 * bytes are a PNG, JPEG, GIF or WebP whatever the file was called. Sent with the message, before
 * its text, only when `capabilities.images`; otherwise the adapter refuses before writing.
 */
export interface TurnImage {
  mime: ImageMime;
  dataBase64: string;
  name?: string;
}

export interface TurnSend {
  text: string;
  /** The message's attachments as references; `images` carries their bytes. */
  attachments?: BlobRef[];
  images?: TurnImage[];
  /**
   * Passages of the agent's earlier replies the text is about. An adapter sends `messageText(input)`
   * (feedback.ts) as the message's text, so no provider drops them.
   */
  feedback?: { text: string }[];
  /** Explicit skill references from the composer. */
  skills?: string[];
  effort?: string | null;
  /** Engine-authored (a sub-agent wake, subagents.md §4.3) rather than typed by the user. */
  origin?: "user" | "engine";
}

/**
 * `accepted: false` proves the provider didn't take the steer. A steer that was written but never
 * confirmed or refused rejects with `ProviderError("deliveryUnknown")` instead.
 */
export type SteerResult =
  | { accepted: true; steerId: string }
  | { accepted: false; reason: "notRunning" | "turnMismatch" | "unsupported" };

export interface ProviderSession {
  readonly init: SessionInit;
  /**
   * Starts a turn and returns its events. The input is written before this returns, so the engine
   * must persist `send.writeBegin` before calling. Throws `ProviderError("busy")` without writing
   * anything if a turn is running. The stream always ends with exactly one `turn.ended`.
   */
  send(input: TurnSend): AsyncIterable<NormalizedEvent>;
  /** Present when `init.capabilities.steer.supported`. Resolves once the provider confirms. */
  steer?(input: TurnSend): Promise<SteerResult>;
  /** Asks the running turn to stop; the stream then ends with `turn.ended`. No-op when idle. */
  interrupt(): Promise<void>;
  /** Answers an open request once. Rejects with `unknownRequest` or `alreadyAnswered`. */
  respond(requestId: string, answer: ProviderAnswer): Promise<void>;
  /**
   * What the user allowed "for this session" so far, restored ones included, as strings only this
   * adapter reads (`OpenOptions.sessionGrants`). Up to date once `respond` resolved.
   */
  readonly sessionGrants?: readonly string[];
  /**
   * Whether the agent left something going that ends with the process: a background command, a
   * sub-agent of its own, a wake-up it scheduled. Asked between turns, before the engine closes an
   * idle session; absent means never. An adapter that can't tell answers true.
   */
  backgroundWork?(): Promise<boolean>;
  /**
   * Ends the session and its whole process tree (graceful, then forced). A running turn's stream
   * ends with `turn.ended { status: "interrupted", cause: "sessionClosed" }`.
   */
  close(): Promise<void>;
}

export interface ProviderAdapter {
  /** Stable adapter id, e.g. `claude`, `codex`, `fake`. */
  readonly id: string;
  /** The product name clients show (`ProviderInfo.displayName`). */
  readonly displayName: string;
  /** The bundled logo clients draw (`ProviderInfo.logo`); none gets a neutral mark. */
  readonly logo?: string;
  detect(ctx: DetectContext): Promise<DetectResult>;
  models(ctx: DetectContext): Promise<ProviderModel[]>;
  capabilities(model: string, account: AuthSource): AdapterCapabilities;
  open(options: OpenOptions): Promise<ProviderSession>;
  /** Rejects with `resumeFailed` when the provider no longer has the session. */
  resume(sessionId: string, options: OpenOptions): Promise<ProviderSession>;
  /** Present when the provider reports its plan's limits. */
  readonly limits?: ProviderLimitsSource;
  /** Present when the provider reports the prepaid credits left on the key it bills. */
  readonly credits?: ProviderCreditsSource;
  /** Present when the provider can run more than one sign-in, each from its own folder (M3.38). */
  readonly accounts?: AccountSupport;
  /** Present when Mythra can tell how the program was installed, and update it that way. */
  readonly updates?: UpdateSupport;
}

/**
 * Plan limits as the provider reports them. Reads are free (no model request) but not instant, so
 * the engine reads rarely and relies on pushes between reads.
 */
export interface ProviderLimitsSource {
  /** The plan's limits now. Null: the account has none (API-key billing, signed out). */
  read(ctx: DetectContext): Promise<LimitsReport | null>;
  /** Pushes the provider sends on its own (during turns). Returns the unsubscribe. */
  subscribe(listener: LimitsListener): () => void;
}

/** Prepaid credits left on the key the provider bills (M3.34). Reads are free and on demand. */
export interface ProviderCreditsSource {
  /**
   * The credits now. Null: there is nothing to read (no key saved). Throws when the provider
   * didn't answer, or answered without a number: the engine then shows them as unavailable.
   */
  read(ctx: DetectContext): Promise<CreditsReport | null>;
}

// ── Updating the program (Settings › Updates; what the ways of installing share is in updates.ts) ──

/** How the engine starts an update: the program itself, or a fixed line through the shell. */
type UpdateCommand =
  { kind: "argv"; file: string; args: readonly string[] } | { kind: "shell"; line: string };

/** The user's install of a program. */
export interface InstalledProgram {
  path: string;
  version: string;
  /** How it was installed, in words: "npm", "Homebrew", "Its own installer". */
  method: string;
  /** Null: Mythra can't update this install, and `note` says why. */
  run: { command: UpdateCommand; env: Record<string, string>; cwd: string } | null;
  /** What the user would type; null when Mythra can't tell. */
  command: string | null;
  note: string | null;
  /**
   * The update installs beside the running version and never touches its files. False: it replaces
   * them, so nothing may run the program meanwhile (Windows can't overwrite a running one).
   */
  sideBySide: boolean;
  /** Asks for the newest version this way of installing offers. Throws when nobody answered. */
  latest(get: typeof fetch): Promise<string>;
}

export interface UpdateSupport {
  /** Which program it is; providers with the same one share an install (OpenRouter runs on Codex). */
  readonly program: string;
  /** Finds the program again, whatever was found before. Null: not installed. */
  inspect(ctx: DetectContext): Promise<InstalledProgram | null>;
  /** Ends the adapter's idle processes of the program, so its files can be replaced. */
  release?(): Promise<void>;
  /** Why an update failed, from what it printed, when the text says; the engine's words otherwise. */
  explain?(log: string): string | null;
  /** The program said the new version is in place, though its update may not have exited yet. */
  finished?(log: string): boolean;
}
