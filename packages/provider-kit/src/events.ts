// Normalized provider events: the closed union every adapter yields from `session.send()`.
// The engine's lifecycle reducer (docs/spec/lifecycle.md §2) consumes these and turns them into the
// items of protocol.md §5.5. Every event belongs to the turn whose iterable carries it, so no event
// repeats the Mythra turn id.
import { ImageSource, RequestAnswer, RequestPrompt, ToolKind } from "@mythra/protocol";
import { z } from "zod";

/** A provider-native id (item, tool call, request). Unique within one session. */
const NativeId = z.string().min(1);

/**
 * Why a turn failed. Mirrors protocol `Turn.error.kind` minus the kinds the engine decides itself
 * (`billingRefused` happens before any send; `startTimeout` is an engine timer).
 */
export const TurnErrorKind = z.enum(["usageLimit", "auth", "crash", "protocol", "unknown"]);
export type TurnErrorKind = z.infer<typeof TurnErrorKind>;

export const TurnFailure = z.object({
  kind: TurnErrorKind,
  message: z.string(),
  /** When a usage limit resets, if the provider says. */
  retryAt: z.iso.datetime().optional(),
});
export type TurnFailure = z.infer<typeof TurnFailure>;

// ── Turn lifecycle ─────────────────────────────────────────────────────────────────────────────

/** The provider's start reply: the turn was accepted (lifecycle T9/T10). */
export const TurnStarted = z.object({
  type: z.literal("turn.started"),
  providerTurnId: NativeId.optional(),
});

/**
 * The turn's terminal event; always the last event of a `send()` stream, exactly once. It can
 * arrive with no `turn.started` before it: completion before the start reply is valid (T11).
 */
export const TurnEnded = z
  .object({
    type: z.literal("turn.ended"),
    status: z.enum(["completed", "failed", "interrupted"]),
    error: TurnFailure.optional(),
    /** Set when the adapter, not the provider, ended the stream. */
    cause: z.enum(["sessionClosed", "processExited"]).optional(),
    /**
     * True only when a quirk-registered provider error proves the input was never accepted
     * (lifecycle §3, `inFlight → notSent`). Absent means "accepted or unknown".
     */
    notAccepted: z.literal(true).optional(),
  })
  .refine((e) => (e.status === "failed") === (e.error !== undefined), {
    message: "a failed turn carries an error, and only a failed turn does",
  });

// ── Text ───────────────────────────────────────────────────────────────────────────────────────

export const TextChannel = z.enum(["assistant", "reasoning"]);

export const TextDelta = z.object({
  type: z.literal("text.delta"),
  channel: TextChannel,
  itemId: NativeId,
  delta: z.string(),
});

/** The full text of a streamed item, when the provider gives it; it replaces the deltas. */
export const TextCompleted = z.object({
  type: z.literal("text.completed"),
  channel: TextChannel,
  itemId: NativeId,
  text: z.string(),
});

// ── Tools ──────────────────────────────────────────────────────────────────────────────────────

export const ToolStarted = z.object({
  type: z.literal("tool.started"),
  itemId: NativeId,
  tool: ToolKind,
  title: z.string(),
  /** Set for activity inside a native sub-agent: the `subagent` tool item that owns it. */
  parentItemId: NativeId.optional(),
  command: z.object({ cmd: z.string(), cwd: z.string().optional() }).optional(),
  paths: z.array(z.string()).optional(),
  mcp: z.object({ server: z.string(), tool: z.string() }).optional(),
  subagent: z
    .object({
      description: z.string(),
      agentType: z.string().optional(),
      model: z.string().optional(),
    })
    .optional(),
});

export const ToolUpdated = z.object({
  type: z.literal("tool.updated"),
  itemId: NativeId,
  /** Appended output (command stdout/stderr, tool progress text). */
  output: z.string().optional(),
  summary: z.string().optional(),
});

export const ToolCompleted = z.object({
  type: z.literal("tool.completed"),
  itemId: NativeId,
  status: z.enum(["done", "failed", "cancelled"]),
  exitCode: z.int().optional(),
  summary: z.string().optional(),
});

// ── Requests ───────────────────────────────────────────────────────────────────────────────────

/** Only these prompt kinds come from providers; `childLaunch`/`runControl` are engine-made. */
export const ProviderPrompt = RequestPrompt.refine(
  (p) => p.kind === "approval" || p.kind === "question",
  { message: "providers raise only approval and question requests" },
);

export const ApprovalOption = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(["allow", "allowSession", "deny", "other"]),
});

export const RequestOpened = z.object({
  type: z.literal("request.opened"),
  requestId: NativeId,
  prompt: ProviderPrompt,
  /** Approval choices; empty for questions. */
  options: z.array(ApprovalOption),
});

/** The provider resolved or withdrew an open request itself (CODEX-010). */
export const RequestWithdrawn = z.object({
  type: z.literal("request.withdrawn"),
  requestId: NativeId,
  reason: z.enum(["providerResolved", "turnEnded", "cancelled"]),
});

/**
 * A request of a kind the adapter doesn't understand. The adapter has already answered it with a
 * deny (fail closed, lifecycle R2); this event only makes it visible.
 */
export const RequestUnsupported = z.object({
  type: z.literal("request.unsupported"),
  requestId: NativeId,
  method: z.string(),
  detail: z.string().optional(),
});

// ── Images ─────────────────────────────────────────────────────────────────────────────────────

/**
 * A picture the provider produced or looked at: a generated image, a screenshot or image a tool
 * returned, or an image file the agent viewed. The adapter passes bytes it got on the wire
 * (`base64`, the MIME type only a hint) or a path it was told about (`path`); the engine reads,
 * checks and stores it, and refuses a path outside the thread's checkout (decisions/0007).
 */
export const ImageProduced = z.object({
  type: z.literal("image"),
  /** Unique per image within the session (an item id, or a tool call id plus an index). */
  itemId: NativeId,
  source: ImageSource,
  image: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("base64"), data: z.string().min(1), mime: z.string().optional() }),
    z.object({ kind: z.literal("path"), path: z.string().min(1) }),
  ]),
  /** The tool call it came from, when there is one. */
  toolItemId: NativeId.optional(),
  alt: z.string().optional(),
  caption: z.string().optional(),
});

// ── Steer, plan, usage, diagnostics ────────────────────────────────────────────────────────────

/** A steer was confirmed delivered into the running turn (CLAUDE-011). */
export const SteerAccepted = z.object({
  type: z.literal("steer.accepted"),
  steerId: NativeId,
});

export const PlanUpdated = z.object({
  type: z.literal("plan.updated"),
  steps: z.array(
    z.object({ text: z.string(), status: z.enum(["pending", "inProgress", "completed"]) }),
  ),
  explanation: z.string().optional(),
});

export const TokenUsage = z.object({
  inputTokens: z.int().min(0),
  outputTokens: z.int().min(0),
  cachedInputTokens: z.int().min(0),
  reasoningTokens: z.int().min(0).optional(),
  /** The provider's own cost figure, if any; the engine's pricing table decides the estimate. */
  costUsdHint: z.number().min(0).nullable(),
  /**
   * `cumulative` totals cover the whole session or process, not this turn (CLAUDE-021,
   * CODEX-018); the engine subtracts the previous total.
   */
  scope: z.enum(["turn", "cumulative"]),
});
export type TokenUsage = z.infer<typeof TokenUsage>;

export const UsageReported = z.object({
  type: z.literal("usage"),
  usage: TokenUsage,
});

/** Something the adapter saw but couldn't map (a garbage line, an unknown event). Never fatal. */
export const Diagnostic = z.object({
  type: z.literal("diagnostic"),
  level: z.enum(["info", "warn"]),
  message: z.string(),
});

export const NormalizedEvent = z.discriminatedUnion("type", [
  TurnStarted,
  TurnEnded,
  TextDelta,
  TextCompleted,
  ToolStarted,
  ToolUpdated,
  ToolCompleted,
  ImageProduced,
  RequestOpened,
  RequestWithdrawn,
  RequestUnsupported,
  SteerAccepted,
  PlanUpdated,
  UsageReported,
  Diagnostic,
]);
export type NormalizedEvent = z.infer<typeof NormalizedEvent>;
export type NormalizedEventType = NormalizedEvent["type"];
export type EventOf<T extends NormalizedEventType> = Extract<NormalizedEvent, { type: T }>;

/** The answer a provider receives; the same shape the engine stores on the request's claim. */
export const ProviderAnswer = RequestAnswer;
export type ProviderAnswer = z.infer<typeof ProviderAnswer>;

export function isTerminal(e: NormalizedEvent): e is EventOf<"turn.ended"> {
  return e.type === "turn.ended";
}
