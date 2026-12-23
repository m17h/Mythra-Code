// Cursor's ACP frames, both directions, as normalized events: the same code for live sessions and
// for replaying fixtures. A turn is one `session/prompt`; it ends with the prompt's reply.
import type {
  EventOf,
  FrameParser,
  NormalizedEvent,
  RawFrame,
  TurnErrorKind,
} from "@mythra/provider-kit";
import { TurnGuard } from "@mythra/provider-kit";
import { blockText, mcpOf, planUpdated, toolStarted, toolUpdated } from "./items.ts";
import { NativeAgents } from "./native-agents.ts";
import {
  approvalEvent,
  type PermissionRequest,
  parsePermission,
  parseQuestion,
  type QuestionRequest,
  questionEvent,
  requestGrant,
} from "./permissions.ts";
import {
  classify,
  errorText,
  type Frame,
  isAuthRequired,
  isObject,
  type JsonObject,
  type RpcId,
  str,
} from "./wire.ts";

export type OpenRequest = (PermissionRequest | QuestionRequest) & {
  mythra: boolean;
  /** What allowing it for the session is remembered as (`requestGrant`). */
  grant?: string | undefined;
};

export interface CursorParsed {
  turn: NormalizedEvent[];
  outside: NormalizedEvent[];
  /** A request the adapter can't handle: the session answers it with an error. */
  refuse?: { id: RpcId; method: string };
  /** A request that only tells Mythra something: the session answers it with an empty result. */
  acknowledge?: { id: RpcId };
}

/**
 * What Cursor calls notifications but sends as requests, after the tool call they're about has
 * ended. That call showed all of it already.
 * quirk: CURSOR-026
 */
const NOTICES = new Set(["cursor/task", "cursor/update_todos", "cursor/generate_image"]);

/**
 * Errors inside a turn come as a last assistant chunk, and the prompt still ends `end_turn`.
 * quirk: CURSOR-005
 */
const TURN_ERRORS: readonly [RegExp, TurnErrorKind][] = [
  [/^\n\nPlease sign in to continue$/, "auth"],
  [/^\n\nError: \[unauthenticated\]/, "auth"],
  [/^\n\nUpgrade your plan to continue$/, "usageLimit"],
  [/^\n\nAdd a payment method to continue$/, "usageLimit"],
  [/^\n\nCheck your settings to continue$/, "unknown"],
  [/^\n\nError: \w*Error: /, "unknown"],
];

/**
 * ACP's other ways for a prompt to end: the answer stops short, so the turn isn't "completed".
 * quirk: CURSOR-028
 */
const CUT_SHORT: Record<string, string> = {
  refusal: "Cursor refused to go on with this message.",
  max_tokens: "Cursor stopped: the answer reached the model's length limit.",
  max_turn_requests: "Cursor stopped: this message reached its limit of model requests.",
};

export function turnErrorKind(chunk: string): TurnErrorKind | null {
  return TURN_ERRORS.find(([re]) => re.test(chunk))?.[1] ?? null;
}

export interface ParserOptions {
  /** Names of Mythra's own MCP servers in this session. */
  mythraServers?: readonly string[];
  /** The session's folder, to tell writes outside it apart. */
  cwd?: string;
  /** Cursor numbers its requests per process; the prefix keeps request ids unique across them. */
  requestPrefix?: string;
}

export class CursorParser implements FrameParser {
  /** Requests open in the current turn, by request id. */
  readonly requests = new Map<string, OpenRequest>();
  readonly #guard = new TurnGuard();
  readonly #mythra: ReadonlySet<string>;
  readonly #cwd: string | null;
  readonly #prefix: string;
  #promptId: RpcId | null = null;
  #loadId: RpcId | null = null;
  #accepted = false;
  #segment: { channel: "assistant" | "reasoning"; id: string } | null = null;
  #seq = 0;
  #open = new Set<string>();
  #seen = new Set<string>();
  #mythraCalls = new Set<string>();
  #heldError: string | null = null;
  /**
   * Sub-agents Cursor started by itself.
   * quirk: CURSOR-026
   */
  readonly #agents = new NativeAgents();

  constructor(o: ParserOptions = {}) {
    this.#mythra = new Set(o.mythraServers ?? []);
    this.#cwd = o.cwd ?? null;
    this.#prefix = o.requestPrefix ?? "r1";
  }

  /** Something Cursor started may still be running, turn or no turn. */
  get backgroundWork(): boolean {
    return this.#agents.leftWork;
  }

  get turnOpen(): boolean {
    return this.#guard.open;
  }

  push(frame: RawFrame): NormalizedEvent[] {
    const p = this.parse(frame);
    return [...p.turn, ...p.outside];
  }

  end(): NormalizedEvent[] {
    return this.abandon("processExited", "Cursor exited during the turn.");
  }

  /** Ends an open turn the agent never finished. */
  abandon(cause: "processExited" | "sessionClosed", message: string): NormalizedEvent[] {
    if (!this.#guard.open) return [];
    const before = this.#guard.route([...this.#flushHeld(), ...this.#closeTools(false)]).turn;
    const end = this.#guard.abandon(cause, message);
    this.#promptId = null;
    this.#reset();
    return [...before, ...end];
  }

  parse(frame: RawFrame): CursorParsed {
    if (frame.dir === "err") return { turn: [], outside: [] };
    const f = classify(frame.data);
    return frame.dir === "in" ? this.#written(f) : this.#read(f);
  }

  // ── Frames Mythra wrote ──────────────────────────────────────────────────────────────────────

  #written(f: Frame): CursorParsed {
    if (f.kind === "request" && f.method === "session/prompt") {
      this.#promptId = f.id;
      this.#reset();
      this.#guard.begin();
    } else if (f.kind === "request" && f.method === "session/load") {
      this.#loadId = f.id;
    } else if (f.kind === "response") {
      // Mythra answered a request; it's settled either way.
      this.requests.delete(this.#key(f.id));
    }
    return { turn: [], outside: [] };
  }

  // ── Frames Cursor wrote ──────────────────────────────────────────────────────────────────────

  #read(f: Frame): CursorParsed {
    switch (f.kind) {
      case "response":
        if (f.id === this.#loadId) this.#loadId = null;
        return f.id === this.#promptId ? this.#route(this.#ended(f)) : { turn: [], outside: [] };
      case "notification":
        return f.method === "session/update"
          ? this.#route(this.#update(f.params))
          : { turn: [], outside: [] };
      case "request":
        return this.#request(f.id, f.method, f.params);
      default:
        return this.#route([
          {
            type: "diagnostic",
            level: "info",
            message: `unreadable line from Cursor: ${f.text.slice(0, 200)}`,
          },
        ]);
    }
  }

  #ended(f: Extract<Frame, { kind: "response" }>): NormalizedEvent[] {
    this.#promptId = null;
    const events: NormalizedEvent[] = [];
    let end: EventOf<"turn.ended">;
    const stop = isObject(f.result) ? str(f.result.stopReason) : undefined;
    if (f.error) {
      events.push(...this.#flushHeld());
      const kind: TurnErrorKind = isAuthRequired(f.error) ? "auth" : "protocol";
      end = { type: "turn.ended", status: "failed", error: { kind, message: errorText(f.error) } };
    } else if (stop === "cancelled") {
      events.push(...this.#flushHeld());
      end = { type: "turn.ended", status: "interrupted" };
    } else if (this.#heldError !== null) {
      const text = this.#heldError;
      this.#heldError = null;
      const kind = turnErrorKind(text) ?? "unknown";
      end = { type: "turn.ended", status: "failed", error: { kind, message: text.trim() } };
    } else if (stop !== undefined && CUT_SHORT[stop]) {
      // quirk: CURSOR-028
      const error = { kind: "unknown" as const, message: CUT_SHORT[stop] };
      end = { type: "turn.ended", status: "failed", error };
    } else {
      end = { type: "turn.ended", status: "completed" };
    }
    events.push(...this.#closeTools(end.status === "completed"), end);
    return events;
  }

  #update(params: JsonObject): NormalizedEvent[] {
    // Loading a session replays its history first; Mythra never draws provider history.
    // quirk: CURSOR-010
    if (this.#loadId !== null) return [];
    // Updates after the prompt's reply belong to no turn.
    // quirk: CURSOR-020
    if (this.#promptId === null) return [];
    const u = isObject(params.update) ? params.update : {};
    switch (str(u.sessionUpdate)) {
      case "agent_message_chunk":
        return this.#text("assistant", blockText(u.content));
      case "agent_thought_chunk":
        return this.#text("reasoning", blockText(u.content));
      case "tool_call":
        return this.#content(this.#toolCall(u));
      case "tool_call_update":
        return this.#content(this.#toolUpdate(u));
      case "plan":
        return this.#content([planUpdated(u)]);
      default:
        // Commands, mode, title and config updates, and history replay: nothing to show.
        return [];
    }
  }

  #request(id: RpcId, method: string, params: JsonObject): CursorParsed {
    if (NOTICES.has(method)) return { turn: [], outside: [], acknowledge: { id } };
    const requestId = this.#key(id);
    if (this.#promptId === null) {
      // quirk: CURSOR-020
      return { turn: [], outside: [], refuse: { id, method } };
    }
    if (method === "session/request_permission") {
      const req = parsePermission(id, params);
      const mythra =
        this.#mythraCalls.has(req.toolCallId) ||
        [...this.#mythra].some((s) => req.title.startsWith(`${s}: `));
      const mcp = mythra || (req.toolKind === "other" && /^[^:`]+: \S+$/.test(req.title));
      const about = { cwd: this.#cwd, mcp };
      this.requests.set(requestId, { ...req, mythra, grant: requestGrant(req, about) });
      return this.#route(this.#content([approvalEvent(requestId, req, about)]));
    }
    if (method === "cursor/ask_question") {
      // quirk: CURSOR-012
      const q = parseQuestion(id, params);
      this.requests.set(requestId, { ...q, mythra: false });
      return this.#route(this.#content([questionEvent(requestId, q)]));
    }
    // Anything else (client fs, terminals, plan mode's `cursor/create_plan`): refused.
    // quirk: CURSOR-019
    const unsupported: NormalizedEvent = {
      type: "request.unsupported",
      requestId,
      method,
      detail: "Mythra doesn't handle this Cursor request; it was refused.",
    };
    return { ...this.#route(this.#content([unsupported])), refuse: { id, method } };
  }

  // ── Turn content ─────────────────────────────────────────────────────────────────────────────

  /** Content from Cursor during the prompt, after any held text it shows wasn't the last word. */
  #content(events: NormalizedEvent[]): NormalizedEvent[] {
    return this.#accept([...this.#flushHeld(), ...events]);
  }

  /** The first content during the prompt is the evidence Cursor took the turn. */
  #accept(events: NormalizedEvent[], force = false): NormalizedEvent[] {
    if (this.#accepted || (events.length === 0 && !force)) return events;
    this.#accepted = true;
    return [{ type: "turn.started" }, ...events];
  }

  /**
   * ACP marks no message boundaries: a new segment starts when the channel changes or after a
   * new tool call.
   * quirk: CURSOR-011
   */
  #text(channel: "assistant" | "reasoning", text: string | undefined): NormalizedEvent[] {
    if (!text) return [];
    if (channel === "assistant" && turnErrorKind(text) !== null) {
      // Held until the turn's end shows whether it was the last thing said.
      // quirk: CURSOR-005
      const earlier = this.#flushHeld();
      this.#heldError = text;
      return this.#accept(earlier, true);
    }
    if (this.#segment?.channel !== channel) {
      this.#segment = {
        channel,
        id: `${channel === "assistant" ? "msg" : "think"}-${++this.#seq}`,
      };
    }
    return this.#content([{ type: "text.delta", channel, itemId: this.#segment.id, delta: text }]);
  }

  #flushHeld(): NormalizedEvent[] {
    if (this.#heldError === null) return [];
    const text = this.#heldError;
    this.#heldError = null;
    if (this.#segment?.channel !== "assistant")
      this.#segment = { channel: "assistant", id: `msg-${++this.#seq}` };
    return [{ type: "text.delta", channel: "assistant", itemId: this.#segment.id, delta: text }];
  }

  #toolCall(u: JsonObject): NormalizedEvent[] {
    const started = toolStarted(u, this.#mythra);
    // A repeated announcement is an update (or, once the call finished, nothing).
    if (this.#seen.has(started.itemId)) return this.#progress(u);
    this.#segment = null;
    this.#seen.add(started.itemId);
    this.#open.add(started.itemId);
    const mcp = mcpOf(u);
    if (mcp && this.#mythra.has(mcp.server)) this.#mythraCalls.add(started.itemId);
    return [started, ...this.#progress(u)];
  }

  #toolUpdate(u: JsonObject): NormalizedEvent[] {
    const id = str(u.toolCallId);
    if (!id) return [];
    // An update for a call Cursor never announced: announce it first.
    const head = this.#seen.has(id)
      ? []
      : this.#toolCall({
          toolCallId: id,
          title: u.title,
          kind: u.kind,
          rawInput: u.rawInput,
          locations: u.locations,
          status: "pending",
        });
    return [...head, ...this.#progress(u)];
  }

  #progress(u: JsonObject): NormalizedEvent[] {
    return this.#agents.update(u, toolUpdated(u)).filter((e) => this.#settle(e));
  }

  #settle(e: NormalizedEvent): boolean {
    if (e.type === "tool.completed") return this.#open.delete(e.itemId);
    return e.type !== "tool.updated" || this.#open.has(e.itemId);
  }

  /** Calls still open when the turn ends never finished, except agents in the background. */
  #closeTools(turnCompleted: boolean): NormalizedEvent[] {
    const out: NormalizedEvent[] = [...this.#open].map((itemId) => ({
      type: "tool.completed",
      itemId,
      status: this.#agents.endStatus(itemId, turnCompleted),
    }));
    this.#open.clear();
    return out;
  }

  #key(id: RpcId): string {
    return `${this.#prefix}-${String(id)}`;
  }

  #route(events: NormalizedEvent[]): CursorParsed {
    const r = this.#guard.route(events);
    if (events.some((e) => e.type === "turn.ended")) this.#reset();
    return r;
  }

  #reset(): void {
    this.#accepted = false;
    this.#segment = null;
    this.#heldError = null;
    this.#open.clear();
    this.#seen.clear();
    this.#mythraCalls.clear();
    this.#agents.reset();
    this.requests.clear();
  }
}
