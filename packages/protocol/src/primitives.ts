// Shared primitives (protocol.md conventions, §2 and §5.1).
import { z } from "zod";

/** ISO-8601 UTC with milliseconds, e.g. `2026-12-19T10:00:00.000Z`. */
export const Iso = z.iso.datetime({ precision: 3 });
export type Iso = z.infer<typeof Iso>;

/** Client-generated command id, UUID v4 or v7. */
export const Uuid = z.uuid();
export type Uuid = z.infer<typeof Uuid>;

/** Byte sizes, counts, offsets. */
export const Count = z.int().min(0);

export const Sha256Hex = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "expected a lowercase sha256 hex digest");

/** A Git object id (commit or tree): lowercase hex, SHA-1 or SHA-256. */
export const GitOid = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "expected a lowercase git object id");

/** Opaque subscription position, `<instanceId>.<changeSeq>`. Clients never parse it. */
export const Watermark = z.string().min(1);
export type Watermark = z.infer<typeof Watermark>;

/** "openrouter" runs on Codex with OpenRouter as its model provider; "cursor" runs through ACP (decisions/0010). */
export const ProviderId = z.enum(["claude", "codex", "openrouter", "cursor"]);
export type ProviderId = z.infer<typeof ProviderId>;

/** Mythra's ordering of provider permission modes, narrowest first. */
export const AccessLevel = z.enum(["readOnly", "ask", "autoEdit", "full"]);
export type AccessLevel = z.infer<typeof AccessLevel>;

export const Billing = z.enum(["subscription", "apiKey", "cloud", "unknown"]);
export type Billing = z.infer<typeof Billing>;

/**
 * Who pays for a provider that offers a choice (decisions/0011): the user's own sign-in
 * (`subscription`) or an API key Mythra keeps in the OS keychain (`apiKey`).
 */
export const BillingChoice = z.enum(["subscription", "apiKey"]);
export type BillingChoice = z.infer<typeof BillingChoice>;

export const Scope = z.enum(["view", "answer", "stop", "send", "host"]);
export type Scope = z.infer<typeof Scope>;

export const EngineCapability = z.enum([
  "subagents",
  "runSessions",
  "runFind",
  "terminal",
  "voice",
  "usage",
  /** `usage.history` and the `usageHistoryStatus` scan status (decisions/0012). */
  "usageHistory",
  "spendingLimits",
  "relay",
  "handoff",
  "checks",
  "criteria",
  "staleness",
  "tryAnother",
  "reproChecks",
  /** `review.start`: a read-only review of an attempt by another provider (M4.7). */
  "secondOpinion",
  "land",
  "plans",
  "pairing",
  /** Visual and image items, and `blob.read` for their content (decisions/0007). */
  "visuals",
  /** `chat.create`: threads with no project, in a private folder (decisions/0010). */
  "chats",
  /** Undo this turn: `undo.preview`, `turn.undo` and `turn.redo` (decisions/0010). */
  "undo",
  /** `cleanup.preview` and `cleanup.remove`: bulk removal from Mythra (decisions/0010). */
  "cleanup",
  /** @ file mentions: `files.search` lists the files a message can mention (decisions/0010). */
  "fileMentions",
  /** `files.locate` and `host.reveal`: the files an agent mentions, as links to their folder. */
  "fileLinks",
  /** `messages.search`: finds words in what you wrote and what agents replied. */
  "messageSearch",
  /** `TurnInput.feedback`: passages of the agent's replies sent with a message (decisions/0017). */
  "feedback",
  /** More than one sign-in per provider: `accounts.*` and `thread.continueOnAccount` (M3.38). */
  "accounts",
  /** Findings on a diff's lines, Request changes and what each attempt took (M4.5). */
  "findings",
  /** What Mythra's folders take, and safe cleanup: the `disk` topic and `disk.*` (M4.6). */
  "disk",
  /** `github.*`: signing in to GitHub in Mythra (decisions/0017, 7). */
  "github",
  /**
   * GitHub beyond signing in: `git.remote` and `git.push`, `project.publish`, `project.clone`, and
   * merging a Land's pull request.
   */
  "remotes",
  /** The `updates` topic and `updates.*`: updating the providers' programs (Settings › Updates). */
  "programUpdates",
]);
export type EngineCapability = z.infer<typeof EngineCapability>;

export const BlobRef = z.object({
  digest: Sha256Hex,
  size: Count,
  mime: z.string().min(1),
  name: z.string().optional(),
});
export type BlobRef = z.infer<typeof BlobRef>;

export const EntityType = z.enum([
  "engine",
  "provider",
  "project",
  "checkDefinition",
  "checkout",
  "task",
  "criterion",
  "criterionEvaluation",
  "finding",
  "thread",
  "turn",
  "queueEntry",
  "request",
  "item",
  "draft",
  "receipt",
  "checkRun",
  "reviewRun",
  "childTask",
  "followUp",
  "threadLaunch",
  "runConfig",
  "runFind",
  "runSession",
  "terminal",
  "deskEntry",
  "finishedWork",
  "usageSummary",
  "budget",
  "providerLimit",
  "providerCredits",
  "usageHistoryStatus",
  "settings",
  "relayStatus",
  "diskUsage",
  "githubStatus",
  "programUpdates",
]);
export type EntityType = z.infer<typeof EntityType>;

export const EntityRef = z.object({ type: EntityType, id: z.string().min(1) });
export type EntityRef = z.infer<typeof EntityRef>;

/** Aggregates carry `rev` and can be the target of `cmd.expectRev` (protocol.md §4.1). */
export const AggregateType = z.enum([
  "project",
  "checkDefinition",
  "checkout",
  "task",
  "criterion",
  "thread",
  "queueEntry",
  "request",
  "settings",
  "childTask",
  "followUp",
  "runSession",
]);
export type AggregateType = z.infer<typeof AggregateType>;

/** Revision counter of an aggregate. */
export const Rev = z.int().min(0);

/** Plan tags (protocol.md conventions). Methods beyond A1 return CAPABILITY_UNSUPPORTED until built. */
export const Tag = z.enum(["A1", "M4", "M5", "M6"]);
export type Tag = z.infer<typeof Tag>;

export const Empty = z.object({});
export type Empty = z.infer<typeof Empty>;
