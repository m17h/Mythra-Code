// One long-lived Claude session (PLAN §2): a streaming-input SDK query that serves many turns. One
// pump reads the query, one parser turns frames into events, and each send gets its own queue.
import { randomUUID } from "node:crypto";
import type {
  CanUseTool,
  OnElicitation,
  OnUserDialog,
  PermissionResult,
  Query,
  SDKUserMessage,
  SpawnedProcess,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import {
  AsyncQueue,
  type EventOf,
  type FrameRecorder,
  type LimitsReport,
  type NormalizedEvent,
  type OpenOptions,
  type ProcessLauncher,
  type ProviderAnswer,
  ProviderError,
  type ProviderProcess,
  type ProviderSession,
  RequestTracker,
  type SessionEvent,
  SessionGrants,
  type SessionInit,
  type SteerResult,
  type TurnSend,
} from "@mythra/provider-kit";
import { isComposed, refuseWithCommand, unconfirmed, userContent } from "./content.ts";
import { classifySlash, claudeEffort } from "./options.ts";
import { ClaudeParser, type Parsed } from "./parser.ts";
import { type CanUseToolRequest, canUseToolRequest, permissionResult } from "./permissions.ts";
import { grantsOf } from "./session-grants.ts";
import { bridgeSpawn } from "./spawn-bridge.ts";
import { outdatedCliMessage } from "./version.ts";

/** Stop: interrupt, then this long before the tree is killed.
 * quirk: CLAUDE-014 */
const STOP_GRACE_MS = 10_000;
const STEER_ACK_MS = 10_000;
/** Quiet spell before a held result ends the turn: 5 s, or 20 s while a steer is unread. */
const QUIET_MS = 5_000;
const QUIET_STEER_MS = 20_000;

export interface ClaudeSessionConfig {
  launcher: ProcessLauncher;
  /** The answer to a request the session's mode decides by itself (permissions.ts). */
  auto: (toolName: string, input: Record<string, unknown>) => PermissionResult | null;
  recorder: FrameRecorder | null;
  onSessionEvent: OpenOptions["onSessionEvent"];
  /** What the user allowed for the session being resumed. */
  grants?: readonly string[] | undefined;
  /** Plan-limit pushes from this session's stream. */
  onLimits?: (r: LimitsReport) => void;
  /** How long close() lets the CLI save and exit before killing the tree.
   * quirk: CLAUDE-015 */
  closeGraceMs: number;
}

interface Pending {
  req: CanUseToolRequest;
  resolve: (r: PermissionResult) => void;
}

export class ClaudeSession implements ProviderSession {
  init!: SessionInit;
  readonly parser = new ClaudeParser();
  readonly #c: ClaudeSessionConfig;
  readonly #input = new AsyncQueue<SDKUserMessage>();
  readonly #tracker = new RequestTracker();
  #grants: SessionGrants;
  readonly #pending = new Map<string, Pending>();
  readonly #steers = new Map<string, (r: SteerResult | ProviderError) => void>();
  #q: Query | null = null;
  #proc: ProviderProcess | null = null;
  #turn: AsyncQueue<NormalizedEvent> | null = null;
  #prompt: string | null = null;
  #promptQueued = false;
  #closed = false;
  #stopTimer: NodeJS.Timeout | null = null;
  #quietTimer: NodeJS.Timeout | null = null;
  #exited: Promise<void> = Promise.resolve();

  constructor(c: ClaudeSessionConfig) {
    this.#c = c;
    this.#grants = new SessionGrants(c.grants);
    if (c.onLimits) this.parser.onLimits = c.onLimits;
  }

  /** The streaming input the SDK reads; the session opens before any user content exists. */
  get input(): AsyncIterable<SDKUserMessage> {
    return this.#input;
  }

  get query(): Query | null {
    return this.#q;
  }

  stderrTail(): string {
    return this.#proc?.stderrTail() ?? "";
  }

  spawn = (o: SpawnOptions): SpawnedProcess => {
    const b = bridgeSpawn(this.#c.launcher, o, (text) => {
      this.#c.recorder?.record("err", text);
      this.parser.parse({ t: 0, dir: "err", data: text });
    });
    this.#proc = b.proc;
    return b.sdk;
  };

  /** Starts the pump. Iterates the Query itself, never its raw generator.
   * quirk: CLAUDE-030 */
  attach(q: Query): void {
    this.#q = q;
    this.#exited = (async () => {
      let failure: string | null = null;
      try {
        for await (const m of { [Symbol.asyncIterator]: () => q }) this.#out(m);
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
      }
      this.#onExit(failure);
    })();
  }

  /** Records the initialize answer as the fixture's first frame (the subprocess fake replays it). */
  recordInit(response: unknown): void {
    this.#out({
      type: "control_response",
      response: { subtype: "success", request_id: "initialize", response },
    });
  }

  canUseTool: CanUseTool = (toolName, input, options) => {
    const auto = this.#c.auto(toolName, input);
    if (auto) return Promise.resolve(auto);
    // A second ask about one tool call while the first is open gets an id of its own: under the
    // same one it would replace the first, and neither would ever be answered.
    const known = options.toolUseID;
    const requestId = known && !this.#pending.has(known) ? known : randomUUID();
    const req = canUseToolRequest(toolName, input, options);
    if (this.#closed || !this.#turn) {
      return Promise.resolve({ behavior: "deny", message: "No run is active." });
    }
    return new Promise<PermissionResult>((resolve) => {
      this.#pending.set(requestId, { req, resolve });
      options.signal.addEventListener("abort", () => {
        if (!this.#pending.delete(requestId)) return;
        this.#tracker.withdraw(requestId);
        this.#out({ type: "control_cancel_request", request_id: requestId });
        resolve({ behavior: "deny", message: "Cancelled." });
      });
      this.#out({ type: "control_request", request_id: requestId, request: req });
    });
  };

  /** MCP elicitations and dialogs are kinds Mythra doesn't handle: declined.
   * quirk: CLAUDE-031 */
  onElicitation: OnElicitation = (request, options) => {
    this.#unsupported(options.requestId, "elicitation", request.serverName);
    return Promise.resolve({ action: "decline" });
  };

  onUserDialog: OnUserDialog = (request, options) => {
    this.#unsupported(options.requestId, "user_dialog", request.dialogKind);
    return Promise.resolve({ behavior: "cancelled" });
  };

  send(input: TurnSend): AsyncIterable<NormalizedEvent> {
    if (this.#closed) throw new ProviderError("closed", "the session is closed");
    if (this.#turn) throw new ProviderError("busy", "a turn is already running; nothing was sent");
    refuseWithCommand(input);
    const q = new AsyncQueue<NormalizedEvent>();
    this.#turn = q;
    this.#promptQueued = false;
    // Per-send effort is a session-only flag setting, written before the prompt.
    // quirk: CLAUDE-051
    const effort = claudeEffort(input.effort);
    if (effort) void this.#q?.applyFlagSettings({ effortLevel: effort }).catch(() => {});
    this.#prompt = this.#write(input, "later");
    return q;
  }

  steer(input: TurnSend): Promise<SteerResult> {
    if (this.#closed || !this.#turn || this.#stopTimer) {
      return Promise.resolve({ accepted: false, reason: "notRunning" });
    }
    // Only after the prompt reached Claude; before that the steer is never sent.
    // quirk: CLAUDE-011
    if (!this.#promptQueued) return Promise.resolve({ accepted: false, reason: "notRunning" });
    if (classifySlash(input.text) === "command") {
      return Promise.resolve({ accepted: false, reason: "unsupported" });
    }
    return new Promise<SteerResult>((resolve, reject) => {
      let steerId = "";
      // Written but never confirmed: Claude may still read it, so it isn't "not taken".
      const timer = setTimeout(() => settle(unconfirmed()), STEER_ACK_MS);
      const settle = (r: SteerResult | ProviderError) => {
        clearTimeout(timer);
        this.#steers.delete(steerId);
        if (r instanceof ProviderError) reject(r);
        else resolve(r);
      };
      // `next`: read between the parent's steps, without interrupting a reply.
      // quirk: CLAUDE-012
      steerId = randomUUID();
      this.#steers.set(steerId, settle);
      this.#write(input, "next", steerId);
    });
  }

  async interrupt(): Promise<void> {
    if (!this.#turn || this.#closed || this.#stopTimer) return;
    // The deadline starts before the interrupt is written: a wedged CLI never answers.
    // quirk: CLAUDE-014
    this.#stopTimer = setTimeout(
      () => void this.#cutOff("Claude didn't stop in time."),
      STOP_GRACE_MS,
    );
    this.#stopTimer.unref?.();
    this.#in({ type: "control_request", request: { subtype: "interrupt" } });
    // A CLI waiting on a held permission prompt may never acknowledge the interrupt.
    this.#denyPending("The user stopped the run.");
    try {
      await this.#q?.interrupt();
    } catch {
      await this.#cutOff("Claude Code couldn't be reached to stop it.");
    }
  }

  async respond(requestId: string, answer: ProviderAnswer): Promise<void> {
    if (this.#closed) throw new ProviderError("closed", "the session is closed");
    this.#tracker.claim(requestId, answer);
    const p = this.#pending.get(requestId);
    if (!p) throw new ProviderError("unknownRequest", `request ${requestId} is no longer pending`);
    this.#pending.delete(requestId);
    const result = permissionResult(p.req, answer);
    if (result.behavior === "allow" && result.updatedPermissions) {
      this.#grants.allow(grantsOf(p.req)); // quirk: CLAUDE-093
    }
    this.#in({
      type: "control_response",
      response: { subtype: "success", request_id: requestId, response: result },
    });
    p.resolve(result);
  }

  get sessionGrants(): readonly string[] {
    return this.#grants.list;
  }

  async backgroundWork(): Promise<boolean> {
    return this.parser.background.any;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#clearTimers();
    this.#deliver(this.parser.abandon("sessionClosed", "The session was closed."));
    this.#denyPending("The session was closed.");
    // Close input and let the CLI save its transcript and exit by itself; only then kill.
    // quirk: CLAUDE-015, CLAUDE-016
    this.#input.close();
    this.#q?.close();
    const timeout = (ms: number) =>
      new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms).unref());
    const proc = this.#proc;
    if (proc && (await Promise.race([proc.exited, timeout(this.#c.closeGraceMs)])) === "timeout") {
      proc.kill();
      await Promise.race([proc.exited, timeout(5_000)]);
    }
    await Promise.race([this.#exited, timeout(2_000)]);
    await this.#c.recorder?.close();
  }

  #write(input: TurnSend, priority: "later" | "next", uuid: string = randomUUID()): string {
    const msg: SDKUserMessage = {
      type: "user",
      message: { role: "user", content: userContent(input) },
      parent_tool_use_id: null,
      uuid: uuid as NonNullable<SDKUserMessage["uuid"]>,
      ...(priority === "next" ? { priority } : {}),
      ...(isComposed(input) ? { client_composed: true as const } : {}),
    };
    this.#in(msg);
    this.#input.push(msg);
    return uuid;
  }

  /** An inbound frame: recorded, then parsed (the parser tracks prompts, steers and Stop). */
  #in(data: Record<string, unknown> | SDKUserMessage): void {
    this.#c.recorder?.record("in", data);
    this.#deliver(this.parser.parse({ t: 0, dir: "in", data }));
  }

  #out(data: unknown): void {
    this.#c.recorder?.record("out", data);
    this.#ack(data);
    this.#deliver(this.parser.parse({ t: 0, dir: "out", data }));
    // `/clear` starts a new session id; resume must use the latest, and nothing allowed before.
    // quirk: CLAUDE-041
    const id = this.parser.sessionId;
    if (id && this.init && id !== this.init.sessionId) {
      this.init = { ...this.init, sessionId: id };
      this.#grants = new SessionGrants();
    }
    this.#armQuiet();
  }

  /** Lifecycle for our UUIDs: the prompt reached Claude; a steer was taken.
   * quirk: CLAUDE-011 */
  #ack(data: unknown): void {
    const f = data as { type?: unknown; command_uuid?: unknown; state?: unknown };
    if (f?.type !== "command_lifecycle" || typeof f.command_uuid !== "string") return;
    if (f.command_uuid === this.#prompt) this.#promptQueued = true;
    const settle = this.#steers.get(f.command_uuid);
    if (!settle) return;
    if (f.state === "queued" || f.state === "started")
      settle({ accepted: true, steerId: f.command_uuid });
    else settle({ accepted: false, reason: "notRunning" });
  }

  #deliver(p: Parsed | NormalizedEvent[]): void {
    const turn = Array.isArray(p) ? p : p.turn;
    for (const e of turn) {
      if (e.type === "request.opened" && !this.#track(e)) continue;
      if (e.type === "request.withdrawn") this.#tracker.withdraw(e.requestId);
      this.#turn?.push(e);
      if (e.type === "turn.ended") this.#endTurn();
    }
    if (!Array.isArray(p)) for (const e of p.outside) this.#emit({ type: "unsolicited", event: e });
  }

  #endTurn(): void {
    this.#tracker.settleAll();
    this.#denyPending("The run ended.");
    // Unanswered steers were written; the run ended before Claude said what it did with them.
    for (const settle of [...this.#steers.values()]) settle(unconfirmed());
    this.#clearTimers();
    this.#turn?.close();
    this.#turn = null;
    this.#prompt = null;
  }

  /** A held result ends the turn after a quiet spell.
   * quirk: CLAUDE-010 */
  #armQuiet(): void {
    if (this.#quietTimer) clearTimeout(this.#quietTimer);
    this.#quietTimer = null;
    if (!this.#turn || !this.parser.holdingResult) return;
    const ms = this.parser.steerPending ? QUIET_STEER_MS : QUIET_MS;
    this.#quietTimer = setTimeout(() => this.#deliver(this.parser.settle()), ms);
    this.#quietTimer.unref?.();
  }

  /** Stop's deadline passed or the interrupt couldn't be written: end the run, kill the tree. */
  async #cutOff(message: string): Promise<void> {
    this.#deliver(this.parser.abandon("sessionClosed", message));
    await this.close();
  }

  #onExit(failure: string | null): void {
    const stderr = this.#proc?.stderrTail() ?? "";
    const outdated = outdatedCliMessage(stderr);
    const message =
      outdated ?? (failure ? `Claude Code stopped: ${failure}` : this.parser.crashMessage());
    this.#deliver(this.parser.abandon("processExited", message));
    this.#closed = true;
    this.#clearTimers();
    this.#emit({ type: "exited", code: null, signal: null, stderrTail: stderr });
  }

  #unsupported(requestId: string, subtype: string, detail: string): void {
    this.#out({ type: "control_request", request_id: requestId, request: { subtype, detail } });
  }

  #denyPending(message: string): void {
    for (const [id, p] of [...this.#pending]) {
      this.#pending.delete(id);
      p.resolve({ behavior: "deny", message, interrupt: true });
    }
  }

  /** Records a request; a duplicate id is surfaced, never allowed to break the pump. */
  #track(e: EventOf<"request.opened">): boolean {
    try {
      this.#tracker.open(e);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.#turn?.push({ type: "diagnostic", level: "warn", message });
      return false;
    }
  }

  #clearTimers(): void {
    if (this.#stopTimer) clearTimeout(this.#stopTimer);
    if (this.#quietTimer) clearTimeout(this.#quietTimer);
    this.#stopTimer = null;
    this.#quietTimer = null;
  }

  #emit(e: SessionEvent): void {
    try {
      this.#c.onSessionEvent?.(e);
    } catch {
      // A throwing listener must not break the pump.
    }
  }
}
