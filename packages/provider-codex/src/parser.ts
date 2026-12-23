// Codex frames (either direction) to normalized events, for one thread. The live session and
// replay run this same code, which is what makes a recorded fixture prove anything.
import {
  type FrameParser,
  type NormalizedEvent,
  type RawFrame,
  TurnGuard,
} from "@mythra/provider-kit";
import { mapServerRequest, type PendingRequest, requestKey } from "./approvals.ts";
import type { RequestId } from "./generated/index.ts";
import {
  describeStartFailure,
  exitMessage,
  imageOf,
  isToolItem,
  planUpdated,
  reasoningSummary,
  SummaryParts,
  toolCompleted,
  toolStarted,
  turnEnded,
  turnFailure,
  usageEvent,
} from "./items.ts";
import { NativeAgents } from "./native-agents.ts";
import { classify, isObject, type JsonObject, str } from "./wire.ts";

export interface CodexParsed {
  turn: NormalizedEvent[];
  outside: NormalizedEvent[];
  /** A server request the session must refuse with an error reply right away. */
  refuse?: { rawId: RequestId; method: string };
  /** The turn broke; its completion follows, or the session ends it with `fail`. */
  failing?: true;
}

const TRACKED = new Set([
  "thread/start",
  "thread/resume",
  "thread/fork",
  "turn/start",
  "turn/steer",
]);

export class CodexParser implements FrameParser {
  readonly guard = new TurnGuard();
  /** Open server requests by normalized id. */
  readonly requests = new Map<string, PendingRequest>();
  threadId: string | null;
  /** The current turn's Codex id, learned from the reply or `turn/started`, whichever is first. */
  turnId: string | null = null;
  readonly #generation: number;
  readonly #sent = new Map<RequestId, { method: string; params: JsonObject }>();
  readonly #tools = new Set<string>();
  readonly #files = new Map<string, string[]>();
  readonly #compactions = new Set<string>();
  readonly #agents = new NativeAgents();
  readonly #summaryParts = new SummaryParts();
  #lastError: JsonObject | null = null;
  #failing = false;
  #stderr = "";

  constructor(options: { threadId?: string | null; generation?: number } = {}) {
    this.threadId = options.threadId ?? null;
    this.#generation = options.generation ?? 1;
  }

  push(frame: RawFrame): NormalizedEvent[] {
    const p = this.parse(frame);
    return [...p.turn, ...p.outside];
  }

  end(): NormalizedEvent[] {
    return this.#failing ? this.fail() : this.abandon("processExited", exitMessage(this.#stderr));
  }

  /** Ends a turn that broke and was never completed, with the last error Codex gave. */
  fail(): NormalizedEvent[] {
    const error = turnFailure(this.#lastError, "Codex reported a system error.", "crash");
    return this.#route(this.#finish([{ type: "turn.ended", status: "failed", error }])).turn;
  }

  /** Ends an open turn the provider never finished (see TurnGuard.abandon). */
  abandon(cause: "processExited" | "sessionClosed", message: string): NormalizedEvent[] {
    return this.#finish(this.guard.abandon(cause, message));
  }

  parse(frame: RawFrame): CodexParsed {
    if (frame.dir === "err") {
      this.#stderr = String(frame.data).slice(-4096);
      return { turn: [], outside: [] };
    }
    const f = classify(frame.data);
    if (frame.dir === "in") {
      if (f.kind === "request" && TRACKED.has(f.method)) {
        if (f.method === "turn/start" && this.#mine(f.params)) {
          this.guard.begin();
          this.turnId = null;
          this.#lastError = null;
        }
        this.#sent.set(f.id, { method: f.method, params: f.params });
      } else if (f.kind === "response") {
        // Our own answer to a server request: it's settled.
        this.requests.delete(requestKey(this.#generation, f.id));
      }
      return { turn: [], outside: [] };
    }
    switch (f.kind) {
      case "response":
        return this.#route(this.#response(f.id, f.result, f.error?.message));
      case "notification":
        return this.#notification(f.method, f.params);
      case "request":
        return this.#serverRequest(f.id, f.method, f.params);
      case "junk":
        return this.#route([{ type: "diagnostic", level: "warn", message: f.reason }]);
    }
  }

  /** Strict routing by thread id; frames for other threads are not ours. quirk: CODEX-014 */
  #mine(params: JsonObject): boolean {
    const id = str(params.threadId) ?? str(params.conversationId);
    return id === undefined ? false : this.threadId === null || id === this.threadId;
  }

  #response(id: RequestId, result: unknown, error: string | undefined): NormalizedEvent[] {
    const sent = this.#sent.get(id);
    if (!sent) return [];
    this.#sent.delete(id);
    const r = isObject(result) ? result : {};
    switch (sent.method) {
      case "thread/start":
      case "thread/resume":
      case "thread/fork":
        // Only the id is taken; previews never cross the adapter boundary. quirk: CODEX-038
        // Of two starts, the second thread is the session's. quirk: CODEX-072
        if (!error && isObject(r.thread)) this.threadId = str(r.thread.id) ?? this.threadId;
        return [];
      case "turn/start": {
        if (!this.#mine(sent.params)) return [];
        if (error !== undefined) {
          // A definite error reply: Codex refused the input.
          return this.#finish([
            {
              type: "turn.ended",
              status: "failed",
              error: { kind: "protocol", message: describeStartFailure(error) },
              notAccepted: true,
            },
          ]);
        }
        const turnId = isObject(r.turn) ? str(r.turn.id) : undefined;
        // The reply may arrive after the turn already completed; the guard drops it then.
        // quirk: CODEX-002
        if (turnId && this.turnId === null && this.guard.open) this.turnId = turnId;
        return [
          { type: "turn.started", ...(turnId === undefined ? {} : { providerTurnId: turnId }) },
        ];
      }
      case "turn/steer":
        return error === undefined && this.#mine(sent.params)
          ? [
              {
                type: "steer.accepted",
                steerId: str(sent.params.clientUserMessageId) ?? `steer-${String(id)}`,
              },
            ]
          : [];
      default:
        return [];
    }
  }

  /** Whether an event naming `turnId` belongs to the open turn (orphans don't). quirk: CODEX-022 */
  #inTurn(turnId: string | undefined): boolean {
    if (!this.guard.open) return false;
    if (turnId === undefined || this.turnId === null) return true;
    return turnId === this.turnId;
  }

  #notification(method: string, p: JsonObject): CodexParsed {
    // Notifications without a thread id belong to the runtime, never to a run. quirk: CODEX-014
    if (!this.#mine(p)) return { turn: [], outside: [] };
    const turnId = str(p.turnId);
    const item = isObject(p.item) ? p.item : null;
    const forTurn = (events: NormalizedEvent[]): CodexParsed =>
      this.#inTurn(turnId) ? this.#route(events) : { turn: [], outside: events };
    switch (method) {
      case "turn/started": {
        const id = isObject(p.turn) ? str(p.turn.id) : undefined;
        if (!this.#inTurn(id)) {
          return {
            turn: [],
            outside: [
              { type: "diagnostic", level: "info", message: "Codex started a turn on its own." },
            ],
          };
        }
        this.turnId ??= id ?? null;
        return this.#route([
          { type: "turn.started", ...(id === undefined ? {} : { providerTurnId: id }) },
        ]);
      }
      case "turn/completed": {
        const t = isObject(p.turn) ? p.turn : {};
        const id = str(t.id);
        if (!this.#inTurn(id)) return { turn: [], outside: [] };
        return this.#route(this.#finish([turnEnded(t, this.#lastError)]));
      }
      case "item/started":
        if (!item) return { turn: [], outside: [] };
        if (str(item.type) === "fileChange") this.#rememberFiles(item);
        return forTurn(this.#agents.events(item) ?? this.#startTool(item));
      case "item/completed":
        return item ? forTurn(this.#completed(item, turnId)) : { turn: [], outside: [] };
      case "item/agentMessage/delta":
      case "item/reasoning/summaryTextDelta": {
        const delta = str(p.delta) ?? "";
        const itemId = str(p.itemId);
        if (delta === "" || !itemId) return { turn: [], outside: [] };
        if (method === "item/agentMessage/delta") {
          return forTurn([{ type: "text.delta", channel: "assistant", itemId, delta }]);
        }
        const part = this.#summaryParts.delta(itemId, p.summaryIndex, delta); // quirk: CODEX-058
        return forTurn([{ type: "text.delta", channel: "reasoning", itemId, delta: part }]);
      }
      case "item/commandExecution/outputDelta":
      case "item/fileChange/outputDelta": {
        const itemId = str(p.itemId);
        const output = str(p.delta) ?? "";
        if (!itemId || output === "" || !this.#tools.has(itemId)) return { turn: [], outside: [] };
        return forTurn([{ type: "tool.updated", itemId, output }]);
      }
      case "turn/plan/updated":
        return forTurn([planUpdated(p)]);
      case "thread/tokenUsage/updated":
        return this.#usage(p, turnId);
      case "error": {
        const e = isObject(p.error) ? p.error : {};
        const message = str(e.message) ?? "Codex reported an error.";
        if (p.willRetry !== true) this.#lastError = e;
        return forTurn([
          { type: "diagnostic", level: p.willRetry === true ? "info" : "warn", message },
        ]);
      }
      case "thread/status/changed": {
        const type = isObject(p.status) ? str(p.status.type) : undefined;
        // `idle` is only a hint (the turn's own completion ends it); unknown types are ignored.
        // `systemError` comes before the reason and the completion, so it doesn't end the turn
        // here, or every failure would lose its reason. quirk: CODEX-002, CODEX-015
        if (type !== "systemError" || !this.guard.open) return { turn: [], outside: [] };
        this.#failing = true;
        return { turn: [], outside: [], failing: true };
      }
      case "serverRequest/resolved": {
        // Codex resolved or expired it; a late answer would be ignored silently. quirk: CODEX-010
        const raw = p.requestId;
        const key =
          typeof raw === "string" || typeof raw === "number"
            ? requestKey(this.#generation, raw)
            : "";
        if (!this.requests.delete(key)) return { turn: [], outside: [] };
        return forTurn([{ type: "request.withdrawn", requestId: key, reason: "providerResolved" }]);
      }
      case "thread/closed": {
        // Unloading kills the thread's terminals without completing their items. quirk: CODEX-013
        const settled = this.#closeTools();
        if (!this.guard.open) return { turn: [], outside: settled };
        return this.#route(
          this.#finish([
            ...settled,
            {
              type: "turn.ended",
              status: "failed",
              error: { kind: "crash", message: "Codex unloaded the thread." },
            },
          ]),
        );
      }
      case "warning":
        return forTurn([
          { type: "diagnostic", level: "warn", message: str(p.message) ?? "warning" },
        ]);
      case "model/rerouted":
        return forTurn([
          {
            type: "diagnostic",
            level: "info",
            message: `Codex rerouted the model: ${JSON.stringify(p).slice(0, 200)}`,
          },
        ]);
      default:
        return { turn: [], outside: [] };
    }
  }

  #serverRequest(id: RequestId, method: string, p: JsonObject): CodexParsed {
    if (!this.#mine(p)) return { turn: [], outside: [] };
    const mapped = this.guard.open
      ? mapServerRequest(this.#generation, id, method, p, (itemId) => this.#files.get(itemId))
      : null;
    if (mapped) {
      this.requests.set(mapped.pending.requestId, mapped.pending);
      return this.#route([mapped.opened]);
    }
    // Unknown, or outside any turn: refused at once with an error reply. quirk: CODEX-008
    const event: NormalizedEvent = {
      type: "request.unsupported",
      requestId: requestKey(this.#generation, id),
      method,
      detail: "Mythra can't show this request, so it was refused.",
    };
    return { ...this.#route([event]), refuse: { rawId: id, method } };
  }

  #completed(item: JsonObject, turnId: string | undefined): NormalizedEvent[] {
    const itemId = str(item.id);
    const type = str(item.type);
    if (type === "agentMessage") {
      const text = str(item.text) ?? "";
      // Text streams open with an empty item; nothing shows until there is text. quirk: CODEX-036
      return text !== "" && itemId
        ? [{ type: "text.completed", channel: "assistant", itemId, text }]
        : [];
    }
    if (type === "reasoning") {
      if (itemId) this.#summaryParts.done(itemId);
      const text = reasoningSummary(item);
      return text !== "" && itemId
        ? [{ type: "text.completed", channel: "reasoning", itemId, text }]
        : [];
    }
    if (type === "contextCompaction") {
      // Compaction halves may lack an id; one marker per turn. quirk: CODEX-019
      const key = itemId ?? `context-compaction-${turnId ?? this.turnId ?? "?"}`;
      if (this.#compactions.has(key)) return [];
      this.#compactions.add(key);
      return [
        { type: "diagnostic", level: "info", message: "Codex compacted the conversation context." },
      ];
    }
    const agent = this.#agents.events(item);
    if (agent) return agent;
    if (!isToolItem(item) || !itemId) return [];
    const start = this.#tools.has(itemId) ? [] : this.#startTool(item);
    this.#tools.delete(itemId);
    const image = imageOf(item);
    return [...start, ...(image ? [image] : []), toolCompleted(item)];
  }

  #startTool(item: JsonObject): NormalizedEvent[] {
    if (!isToolItem(item)) return [];
    const e = toolStarted(item);
    if (this.#tools.has(e.itemId)) return [];
    this.#tools.add(e.itemId);
    return [e];
  }

  #rememberFiles(item: JsonObject): void {
    const id = str(item.id);
    const changes = Array.isArray(item.changes) ? item.changes.filter(isObject) : [];
    if (id)
      this.#files.set(
        id,
        changes.flatMap((c) => (typeof c.path === "string" ? [c.path] : [])),
      );
  }

  #closeTools(): NormalizedEvent[] {
    const out: NormalizedEvent[] = [...this.#tools].map((itemId) => ({
      type: "tool.completed",
      itemId,
      status: "cancelled",
    }));
    this.#tools.clear();
    return out;
  }

  /**
   * `total` is cumulative billing; `last` is the latest request's context. An update for an older
   * turn is billing only and must not land on the current turn. quirk: CODEX-018
   */
  #usage(p: JsonObject, turnId: string | undefined): CodexParsed {
    const event = usageEvent(p);
    // Before the turn has its id, an update is the replay a resume starts with. quirk: CODEX-078
    const current = this.guard.open && (turnId === undefined || turnId === this.turnId);
    return current ? this.#route([event]) : { turn: [], outside: [event] };
  }

  /** Settles per-turn state before a terminal event: open tools are cancelled. */
  #finish(end: NormalizedEvent[]): NormalizedEvent[] {
    if (end.length === 0) return end;
    const tools = [...this.#agents.close(end), ...this.#closeTools()];
    this.#summaryParts.done();
    this.turnId = null;
    this.#failing = false;
    return [...tools, ...end];
  }

  #route(events: NormalizedEvent[]): CodexParsed {
    const r = this.guard.route(events);
    return { turn: r.turn, outside: r.outside };
  }
}
