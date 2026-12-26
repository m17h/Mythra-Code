// One client connection speaking the protocol (protocol.md §1.2–§4): `hello` first (ticket, version
// N or N−1), then JSON-RPC requests bridged to the engine, and topic subscriptions whose deltas are
// pumped only while the socket keeps up. A subscription that falls behind isn't buffered here: its
// queue in the publish bus overflows and comes back as one `sub.resnapshot` once the socket drains.
import { engine as core } from "@mythra/core";
import {
  type EngineNotice,
  HelloParams,
  type HelloResult,
  isMethod,
  methodSpec,
  negotiateProtocol,
  type Principal,
  type RpcError,
  rpcError,
  Scope,
  SubCloseParams,
  SubOpenParams,
  type VersionAdapter,
  type VisualCheckAsk,
  WS_CLOSE_CODES,
} from "@mythra/protocol";
import type { EngineBridge, HelloInfo, Transport, Versions, WsLimits } from "./types.ts";

export interface SessionOptions {
  engine: EngineBridge;
  redeemTicket(ticket: string): boolean;
  hello: HelloInfo;
  versions: Versions;
  limits: WsLimits;
  /** False once the engine is stopping: a late `hello` gets 4009. */
  accepting(): boolean;
  log(message: string): void;
}

interface SubEntry {
  subId: string;
  sub: core.Subscription | null;
  /** Batches sent so far; the next `sub.delta` is n + 1. */
  n: number;
  /** The `sub.open` answer went out, so deltas may follow it. */
  opened: boolean;
  pending: boolean;
}

interface Request {
  id: string | number;
  method: string;
  params?: unknown;
}

const CLOSE = WS_CLOSE_CODES;

export class Session {
  readonly #t: Transport;
  readonly #o: SessionOptions;
  #phase: "hello" | "ready" | "closed" = "hello";
  #principal: Principal | null = null;
  #adapter: VersionAdapter | null = null;
  #helloTimer: NodeJS.Timeout | null;
  readonly #subs = new Map<string, SubEntry>();
  /** Subscriptions with items waiting, in the order they woke. */
  readonly #ready = new Set<SubEntry>();
  #retry: NodeJS.Timeout | null = null;
  #nextSub = 1;
  #window = { start: 0, count: 0 };
  #streams: Promise<void> = Promise.resolve();

  constructor(transport: Transport, options: SessionOptions) {
    this.#t = transport;
    this.#o = options;
    this.#helloTimer = setTimeout(() => {
      this.#fail(
        null,
        rpcError("HELLO_REQUIRED", "no hello in time"),
        CLOSE.helloRequired,
        "no hello",
      );
    }, options.limits.helloTimeoutMs);
  }

  get ready(): boolean {
    return this.#phase === "ready";
  }

  onText(text: string): void {
    if (this.#phase === "closed") return;
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      this.#error(null, rpcError("PARSE_ERROR", "the frame is not JSON"));
      return;
    }
    if (!isRequest(msg)) {
      const id = (msg as { id?: unknown } | null)?.id;
      this.#error(validId(id) ? id : null, rpcError("INVALID_REQUEST", "not a JSON-RPC request"));
      return;
    }
    if (this.#phase === "hello") {
      if (msg.method !== "hello") {
        this.#fail(
          msg.id,
          rpcError("HELLO_REQUIRED", "send hello first"),
          CLOSE.helloRequired,
          "hello",
        );
      } else {
        this.#hello(msg.id, msg.params);
      }
      return;
    }
    if (!this.#withinRate()) {
      this.#error(msg.id, rpcError("RATE_LIMITED", "too many requests", { retryable: true }));
      return;
    }
    void this.#handle(msg).catch((err) => {
      this.#o.log(`ws: ${msg.method} failed: ${(err as Error).message}`);
      this.#error(msg.id, rpcError("INTERNAL", "the request failed", { retryable: true }));
    });
  }

  /** The socket flushed: deltas that waited can go now. */
  onDrain(): void {
    this.#pump();
  }

  /** The connection is gone: let go of every subscription. */
  onClosed(): void {
    this.#phase = "closed";
    if (this.#helloTimer) clearTimeout(this.#helloTimer);
    if (this.#retry) clearTimeout(this.#retry);
    for (const e of this.#subs.values()) e.sub?.close();
    this.#subs.clear();
    this.#ready.clear();
  }

  notice(n: EngineNotice): void {
    if (this.#phase === "ready") this.#notify("engine.notice", n);
  }

  visualCheck(ask: VisualCheckAsk): boolean {
    // `visual.checked` needs `send`: a connection that can't answer isn't shown the page either.
    if (this.#phase !== "ready" || !this.#principal?.scopes.includes("send")) return false;
    this.#notify("visual.check", ask);
    return true;
  }

  close(code: number, reason: string): void {
    this.#t.close(code, reason);
  }

  #hello(id: string | number, params: unknown): void {
    if (this.#helloTimer) clearTimeout(this.#helloTimer);
    this.#helloTimer = null;
    const p = HelloParams.safeParse(params);
    if (!p.success) {
      const err = rpcError("INVALID_PARAMS", "bad hello", { details: p.error.issues });
      this.#fail(id, err, CLOSE.helloRequired, "bad hello");
      return;
    }
    if (!this.#o.accepting()) {
      const err = rpcError("ENGINE_DRAINING", "the engine is stopping");
      this.#fail(id, err, CLOSE.engineDraining, "engine stopping");
      return;
    }
    // Device tokens arrive with pairing (M6); until then only tickets authenticate.
    const auth = p.data.auth;
    if (auth.kind !== "ticket" || !this.#o.redeemTicket(auth.ticket)) {
      const err = rpcError("UNAUTHENTICATED", "the ticket is unknown, used or expired");
      this.#fail(id, err, CLOSE.authFailed, "unauthenticated");
      return;
    }
    const supported = this.#o.versions.supported;
    const protocol = negotiateProtocol(p.data.protocols, supported);
    if (protocol === null) {
      const err = rpcError("PROTOCOL_UNSUPPORTED", "no common protocol version", {
        details: { supported: [...supported] },
      });
      this.#fail(id, err, CLOSE.noCommonProtocol, "no common protocol");
      return;
    }
    this.#adapter = this.#o.versions.adapterFor(protocol);
    const h = this.#o.hello;
    this.#principal = { id: `local:${h.hostId}`, kind: "local", scopes: [...Scope.options] };
    this.#phase = "ready";
    const result: HelloResult = {
      protocol,
      engine: {
        version: h.version,
        instanceId: h.instanceId,
        hostId: h.hostId,
        hostName: h.hostName,
        platform: h.platform,
        ...(h.doNotTrack ? { doNotTrack: true } : {}),
      },
      principal: this.#principal,
      capabilities: h.capabilities,
      limits: {
        maxInboundFrame: this.#o.limits.maxInboundFrame,
        maxSubscriptions: this.#o.limits.maxSubscriptions,
        maxOutboundBuffer: this.#o.limits.maxOutboundBuffer,
      },
      serverTime: new Date().toISOString(),
    };
    this.#send({ jsonrpc: "2.0", id, result });
  }

  async #handle(msg: Request): Promise<void> {
    const principal = this.#principal as Principal;
    const adapter = this.#adapter as VersionAdapter;
    const { id, method } = msg;
    if (method === "hello") {
      return this.#error(id, rpcError("INVALID_REQUEST", "hello was already sent"));
    }
    const params = adapter.upgradeParams(method, msg.params);
    if (method === "sub.open") return this.#subOpen(id, params);
    if (method === "sub.close") return this.#subClose(id, params);
    const call = async () => {
      const r = await this.#o.engine.dispatch(principal, { method, params });
      if (r.ok) this.#reply(id, method, r.result);
      else this.#error(id, r.error);
    };
    // Stream commands keep their order per connection (protocol.md §4.1).
    if (isMethod(method) && methodSpec(method).kind === "stream") {
      this.#streams = this.#streams.then(call, call);
      return this.#streams;
    }
    return call();
  }

  async #subOpen(id: string | number, params: unknown): Promise<void> {
    if (!this.#principal?.scopes.includes("view")) {
      return this.#error(id, rpcError("FORBIDDEN", "sub.open needs the view scope"));
    }
    const p = SubOpenParams.safeParse(params);
    if (!p.success) {
      this.#error(id, rpcError("INVALID_PARAMS", "bad sub.open", { details: p.error.issues }));
      return;
    }
    if (this.#subs.size >= this.#o.limits.maxSubscriptions) {
      return this.#error(id, rpcError("SUBSCRIPTION_LIMIT", "too many open subscriptions"));
    }
    const subId = `s${this.#nextSub++}`;
    const entry: SubEntry = { subId, sub: null, n: 0, opened: false, pending: false };
    this.#subs.set(subId, entry);
    const { topic, ...topicParams } = p.data.topic as { topic: string } & Record<string, string>;
    try {
      // `since` is read but not used: a fresh snapshot is always a valid answer (§3.1), and the
      // publish bus keeps no ring of past changes yet, so there is nothing to catch up from.
      const r = await this.#o.engine.subscribe(topic as never, topicParams, {
        wake: () => this.#wake(entry),
      });
      if (this.#subs.get(subId) !== entry) {
        r.subscription.close();
        return;
      }
      entry.sub = r.subscription;
      const result = { subId, mode: "snapshot", snapshot: r.snapshot, watermark: r.watermark };
      this.#reply(id, "sub.open", result);
      entry.opened = true;
      if (entry.pending) this.#wake(entry);
    } catch (err) {
      this.#subs.delete(subId);
      this.#error(id, toRpc(err));
    }
  }

  #subClose(id: string | number, params: unknown): void {
    const p = SubCloseParams.safeParse(params);
    if (!p.success) {
      this.#error(id, rpcError("INVALID_PARAMS", "bad sub.close", { details: p.error.issues }));
      return;
    }
    const entry = this.#subs.get(p.data.subId);
    if (entry) {
      this.#subs.delete(entry.subId);
      this.#ready.delete(entry);
      entry.sub?.close();
    }
    this.#reply(id, "sub.close", {});
  }

  #wake(entry: SubEntry): void {
    entry.pending = true;
    if (!entry.opened || this.#subs.get(entry.subId) !== entry) return;
    this.#ready.add(entry);
    this.#pump();
  }

  /** Sends what woken subscriptions hold, while the socket keeps up; else waits for a drain. */
  #pump(): void {
    for (const entry of this.#ready) {
      if (this.#phase !== "ready" || !this.#t.open) return;
      if (this.#t.buffered > this.#o.limits.lowWaterBytes) {
        // 'drain' only fires after a write was refused; re-check on a timer as well.
        this.#retry ??= setTimeout(() => {
          this.#retry = null;
          this.#pump();
        }, 25);
        return;
      }
      this.#ready.delete(entry);
      entry.pending = false;
      for (const item of entry.sub?.take() ?? []) this.#deliver(entry, item);
    }
  }

  #deliver(entry: SubEntry, item: core.SubItem): void {
    const subId = entry.subId;
    if (item.kind === "delta") {
      entry.n++;
      this.#notify("sub.delta", { subId, n: entry.n, watermark: item.watermark, ops: item.ops });
    } else if (item.kind === "resnapshot") {
      const { reason, snapshot, watermark } = item;
      this.#notify("sub.resnapshot", { subId, reason, snapshot, watermark });
    } else {
      this.#subs.delete(subId);
      this.#ready.delete(entry);
      this.#notify("sub.closed", { subId, reason: item.reason });
    }
  }

  #notify(method: string, params: unknown): void {
    const out = this.#adapter?.downgradeNotification(method, params) ?? params;
    this.#send({ jsonrpc: "2.0", method, params: out });
  }

  #reply(id: string | number, method: string, result: unknown): void {
    const out = this.#adapter?.downgradeResult(method, result) ?? result;
    const text = JSON.stringify({ jsonrpc: "2.0", id, result: out });
    if (Buffer.byteLength(text) > this.#o.limits.maxOutboundFrame) {
      // Snapshots and pages are bounded by design (§3.3); one this big is an engine bug.
      this.#o.log(`ws: ${method} result of ${text.length} bytes is over the frame limit`);
      this.#error(id, rpcError("INTERNAL", `the ${method} result is too large`));
      return;
    }
    this.#write(text);
  }

  #error(id: string | number | null, error: RpcError): void {
    this.#send({ jsonrpc: "2.0", id, error });
  }

  /** Answers with `error`, then closes with `code`. */
  #fail(id: string | number | null, error: RpcError, code: number, reason: string): void {
    this.#error(id, error);
    this.#t.close(code, reason);
  }

  #send(frame: object): void {
    this.#write(JSON.stringify(frame));
  }

  #write(text: string): void {
    if (!this.#t.open) return;
    this.#t.send(text);
    if (this.#t.buffered > this.#o.limits.maxOutboundBuffer) {
      this.#o.log("ws: closing a slow consumer");
      this.#t.close(CLOSE.slowConsumer, "slow consumer");
    }
  }

  #withinRate(): boolean {
    const now = Date.now();
    if (now - this.#window.start >= 1_000) this.#window = { start: now, count: 0 };
    this.#window.count++;
    return this.#window.count <= this.#o.limits.maxRequestsPerSecond;
  }
}

function validId(id: unknown): id is string | number {
  return (typeof id === "string" && id.length > 0) || Number.isInteger(id);
}

function isRequest(msg: unknown): msg is Request {
  if (msg === null || typeof msg !== "object" || Array.isArray(msg)) return false;
  const m = msg as Record<string, unknown>;
  return (
    m.jsonrpc === "2.0" && validId(m.id) && typeof m.method === "string" && m.method.length > 0
  );
}

function toRpc(err: unknown): RpcError {
  return core.toEngineError(err).toRpc();
}
