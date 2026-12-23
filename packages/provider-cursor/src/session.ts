// A live Cursor session on its own `cursor-agent acp` process: one parser, one turn at a time, one
// request tracker. The mode answers what it decides itself; everything else goes to the user.
import {
  AsyncQueue,
  type ExitInfo,
  type FrameRecorder,
  messageText,
  type NormalizedEvent,
  type OpenOptions,
  type ProviderAnswer,
  ProviderError,
  type ProviderSession,
  RequestTracker,
  type SessionEvent,
  SessionGrants,
  type SessionInit,
  type TurnSend,
} from "@mythra/provider-kit";
import { RpcReplyError } from "./connection.ts";
import { type CursorHome, removeSessionStore } from "./home.ts";
import { type CursorParsed, CursorParser, type OpenRequest } from "./parser.ts";
import {
  autoResult,
  type CursorModeId,
  permissionResult,
  questionResult,
  sessionOption,
} from "./permissions.ts";
import type { AcpProcess, AcpSink } from "./process.ts";
import { isObject } from "./wire.ts";

export interface SessionDeps {
  proc: AcpProcess;
  options: OpenOptions;
  mode: CursorModeId;
  home: CursorHome;
  platform: NodeJS.Platform;
}

/** Each process numbers its requests from scratch; this tells them apart. */
let processes = 0;

interface Turn {
  queue: AsyncQueue<NormalizedEvent>;
  stopping: boolean;
}

/** MCP headers carry the session's bearer token: never recorded. */
function redactFrame(data: unknown): unknown {
  if (!isObject(data) || !isObject(data.params) || !Array.isArray(data.params.mcpServers))
    return data;
  const mcpServers = data.params.mcpServers.map((s) =>
    isObject(s) && Array.isArray(s.headers)
      ? { ...s, headers: s.headers.map((h) => (isObject(h) ? { ...h, value: "[scrubbed]" } : h)) }
      : s,
  );
  return { ...data, params: { ...data.params, mcpServers } };
}

export class CursorSession implements ProviderSession, AcpSink {
  init!: SessionInit;
  readonly parser: CursorParser;
  readonly #d: SessionDeps;
  readonly #tracker = new RequestTracker();
  readonly #recorder: FrameRecorder | null;
  /** What the user allowed for this session. quirk: CURSOR-032 */
  readonly #grants: SessionGrants;
  #sessionId = "";
  #turn: Turn | null = null;
  #closed = false;

  constructor(d: SessionDeps) {
    this.#d = d;
    this.#recorder = d.options.recorder ?? null;
    this.#grants = new SessionGrants(d.options.sessionGrants);
    this.parser = new CursorParser({
      mythraServers: (d.options.mcpServers ?? []).map((s) => s.name),
      cwd: d.options.cwd,
      requestPrefix: `r${++processes}`,
    });
    d.proc.sink = this;
  }

  /** Sets the session id once `session/new` or `session/load` returned. */
  bind(sessionId: string): void {
    this.#sessionId = sessionId;
  }

  // ── AcpSink ──────────────────────────────────────────────────────────────────────────────────

  onFrame(dir: "in" | "out", data: unknown): void {
    this.#recorder?.record(dir, redactFrame(data));
    this.#deliver(this.parser.parse({ t: 0, dir, data }));
  }

  onStderr(text: string): void {
    this.#recorder?.record("err", text);
  }

  onExit(info: ExitInfo, stderrTail: string, cause: string | null): void {
    const last = stderrTail.trim().split(/\r?\n/).pop() ?? "";
    const why = cause ?? info.spawnError ?? `Cursor exited (code ${info.code ?? info.signal})`;
    this.#deliver({
      turn: this.parser.abandon("processExited", last ? `${why}: ${last}` : `${why}.`),
      outside: [],
    });
    const wasOpen = !this.#closed;
    this.#closed = true;
    if (wasOpen) this.#emit({ type: "exited", code: info.code, signal: info.signal, stderrTail });
    void this.#recorder?.close();
  }

  // ── ProviderSession ──────────────────────────────────────────────────────────────────────────

  send(input: TurnSend): AsyncIterable<NormalizedEvent> {
    if (this.#closed || !this.#d.proc.alive)
      throw new ProviderError("closed", "the session is closed");
    // A second prompt would cancel the running one, so a busy session refuses.
    // quirk: CURSOR-006
    if (this.#turn) throw new ProviderError("busy", "a turn is already running; nothing was sent");
    const images = input.images ?? [];
    const text = messageText(input);
    if (images.length > 0 && !this.init.capabilities.images) {
      throw new ProviderError(
        "unsupported",
        "this Cursor build doesn't take images; nothing was sent",
      );
    }
    if (text.trim() === "" && images.length === 0) {
      throw new ProviderError("protocol", "the message is empty; nothing was sent");
    }
    const prompt = [
      ...images.map((i) => ({ type: "image", mimeType: i.mime, data: i.dataBase64 })),
      { type: "text", text },
    ];
    const turn: Turn = { queue: new AsyncQueue<NormalizedEvent>(), stopping: false };
    this.#turn = turn;
    void this.#prompt(turn, prompt);
    return turn.queue;
  }

  async interrupt(): Promise<void> {
    const turn = this.#turn;
    if (!turn || this.#closed || turn.stopping) return;
    turn.stopping = true;
    this.#d.proc.rpc.notify("session/cancel", { sessionId: this.#sessionId });
    // ACP: after a cancel the client answers every open request as cancelled.
    for (const [id, req] of [...this.parser.requests]) {
      this.#cancelRequest(id, req.rpcId);
    }
  }

  async respond(requestId: string, answer: ProviderAnswer): Promise<void> {
    if (this.#closed) throw new ProviderError("closed", "the session is closed");
    const req = this.parser.requests.get(requestId);
    if (!req) {
      this.#tracker.claim(requestId, answer);
      throw new ProviderError("unknownRequest", `no open request ${requestId}`);
    }
    const result =
      req.kind === "approval" ? permissionResult(req, answer) : questionResult(req, answer);
    this.#tracker.claim(requestId, answer);
    if (req.kind === "approval" && req.grant && answer.kind === "approval") {
      if (answer.optionId === sessionOption(req)) this.#grants.allow([req.grant]);
    }
    await this.#d.proc.rpc.respond(req.rpcId, result);
  }

  get sessionGrants(): readonly string[] {
    return this.#grants.list;
  }

  async backgroundWork(): Promise<boolean> {
    return this.parser.backgroundWork;
  }

  async close(): Promise<void> {
    if (this.#closed) {
      await this.#recorder?.close();
      return;
    }
    this.#closed = true;
    if (this.#turn && this.#sessionId) {
      this.#d.proc.rpc.notify("session/cancel", { sessionId: this.#sessionId });
    }
    this.#deliver({ turn: this.parser.abandon("sessionClosed", "closed"), outside: [] });
    await this.#d.proc.shutdown();
    // A one-off session leaves nothing behind in Mythra's Cursor folder.
    if (this.#d.options.ephemeral && this.#sessionId) {
      removeSessionStore(this.#d.home, this.#sessionId, this.#d.platform);
    }
    await this.#recorder?.close();
  }

  // ── Internals ────────────────────────────────────────────────────────────────────────────────

  async #prompt(turn: Turn, prompt: unknown[]): Promise<void> {
    try {
      // The reply ends the turn through the parser; it can take as long as the turn.
      await this.#d.proc.rpc.request("session/prompt", { sessionId: this.#sessionId, prompt });
    } catch (err) {
      // An error reply was parsed; a lost process ends the turn through onExit, and so does a
      // write Cursor didn't take, which retires the process.
      // quirk: CURSOR-023
      if (err instanceof RpcReplyError || this.#turn !== turn || !this.#d.proc.alive) return;
      // Any other failed write on a live process: the stream can't be trusted any more.
      const message = err instanceof Error ? err.message : String(err);
      this.#deliver({ turn: this.parser.abandon("processExited", message), outside: [] });
      this.#closed = true;
      void this.#d.proc.shutdown(0);
    }
  }

  #cancelRequest(requestId: string, rpcId: number | string): void {
    this.#tracker.withdraw(requestId);
    void this.#d.proc.rpc.respond(rpcId, { outcome: { outcome: "cancelled" } }).catch(() => {});
    this.#turn?.queue.push({ type: "request.withdrawn", requestId, reason: "cancelled" });
  }

  #deliver(p: CursorParsed): void {
    if (p.refuse) {
      // quirk: CURSOR-019
      const { id, method } = p.refuse;
      void this.#d.proc.rpc
        .respondError(id, -32601, `Mythra doesn't handle "${method}" requests; refused.`)
        .catch(() => {});
    }
    // quirk: CURSOR-026
    if (p.acknowledge) void this.#d.proc.rpc.respond(p.acknowledge.id, {}).catch(() => {});
    for (const e of p.turn) {
      if (e.type === "request.opened" && !this.#open(e)) continue;
      this.#turn?.queue.push(e);
      if (e.type === "turn.ended") this.#settleTurn();
    }
    for (const e of p.outside) this.#emit({ type: "unsolicited", event: e });
  }

  /** False when the request was answered here (by the mode, or because Stop is under way). */
  #open(e: Extract<NormalizedEvent, { type: "request.opened" }>): boolean {
    const req = this.parser.requests.get(e.requestId);
    if (!req) return false;
    const auto =
      req.kind === "approval"
        ? (autoResult(this.#d.mode, req, req.mythra) ?? this.#allowed(req))
        : null;
    if (auto) {
      void this.#d.proc.rpc.respond(req.rpcId, auto).catch(() => {});
      return false;
    }
    try {
      this.#tracker.open(e);
    } catch (err) {
      this.#turn?.queue.push({ type: "diagnostic", level: "warn", message: String(err) });
      return false;
    }
    if (this.#turn?.stopping) {
      this.#turn.queue.push(e);
      this.#cancelRequest(e.requestId, req.rpcId);
      return false;
    }
    return true;
  }

  /** The user allowed this for the session, and this process doesn't know it: the same answer. */
  #allowed(req: Extract<OpenRequest, { kind: "approval" }>) {
    const optionId = sessionOption(req);
    if (!optionId || !req.grant || this.#turn?.stopping || !this.#grants.covers([req.grant])) {
      return null;
    }
    this.#grants.allow([req.grant]);
    return permissionResult(req, { kind: "approval", optionId });
  }

  #settleTurn(): void {
    this.#tracker.settleAll();
    this.#turn?.queue.close();
    this.#turn = null;
  }

  #emit(e: SessionEvent): void {
    try {
      this.#d.options.onSessionEvent?.(e);
    } catch {
      // A throwing listener must not break the pump.
    }
  }
}
