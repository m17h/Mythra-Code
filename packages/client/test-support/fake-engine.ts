// An in-memory engine that speaks the client protocol (protocol.md §1.2–§4): hello with ticket auth
// and version negotiation, subscriptions with snapshots, watermarks, catch-up and ordered deltas,
// and commands with receipts (idempotent by principal + cmd.id) and expectRev checks. Tests drive it
// directly (put/remove entities, drop connections, skip a delta) to reach the hard cases.
import {
  type CommandName,
  type CommandSpec,
  type EngineCapability,
  type EntityType,
  HelloParams,
  isMethod,
  methodSpec,
  negotiateProtocol,
  paramsSchema,
  rpcError,
  SUPPORTED_PROTOCOLS,
  TopicRef,
} from "@mythra/protocol";
import { topicKey } from "../src/normalize.ts";
import { expectRevRequired, targetIdOf } from "../src/revs.ts";
import type { SocketFactory } from "../src/socket.ts";
import { TEST_HOST_ID, TEST_TIME } from "./builders.ts";
import { FakeRpcError, helloResult, stableJson } from "./fake-rpc.ts";
import { type ServerSocket, socketPair } from "./fake-socket.ts";
import { type Change, World } from "./fake-world.ts";

interface CommandContext {
  engine: FakeEngine;
  /** Merges `patch` into an entity, bumps its `rev`, publishes it, and reports it in `revs`. */
  update(type: EntityType, id: string, patch: Record<string, unknown>): void;
}
export type Handler = (args: Record<string, unknown>, ctx: CommandContext) => unknown;

interface EngineSub {
  ref: TopicRef;
  key: string;
  n: number;
}
interface EngineConn {
  socket: ServerSocket;
  principal: string | null;
  subs: Map<string, EngineSub>;
}
interface Outcome {
  result?: unknown;
  error?: ReturnType<typeof rpcError>;
}

export interface FakeEngineOptions {
  /** What the engine speaks. Default: this build's [N−1, N]. */
  protocols?: number[];
  hostId?: string;
  /** What hello says the engine can do. Default: `FAKE_CAPABILITIES`. */
  capabilities?: readonly EngineCapability[];
}

export class FakeEngine {
  readonly world: World;
  protocols: number[];
  readonly capabilities: readonly EngineCapability[] | undefined;
  instanceId = "inst1";
  /** `DO_NOT_TRACK` is set where it runs. */
  doNotTrack = false;
  changeSeq = 0;
  /** Every request after hello, in arrival order. */
  readonly requests: { method: string; params: Record<string, unknown> }[] = [];
  /** Commands actually executed (duplicates answered from a receipt aren't). */
  readonly executed: { method: string; commandId: string }[] = [];
  connectionCount = 0;
  private readonly ring: { seq: number; changes: Change[] }[] = [];
  private readonly tickets = new Set<string>();
  private readonly conns = new Set<EngineConn>();
  private readonly receipts = new Map<string, { hash: string; outcome: Outcome }>();
  private readonly handlers = new Map<string, Handler>();
  private readonly loseResponse = new Set<string>();
  private readonly skipNext = new Set<string>();
  private subCounter = 0;
  private ticketCounter = 0;

  constructor(opts: FakeEngineOptions = {}) {
    this.world = new World(opts.hostId ?? TEST_HOST_ID);
    this.protocols = opts.protocols ?? [...SUPPORTED_PROTOCOLS];
    this.capabilities = opts.capabilities;
  }

  /** Pass as `createSocket` to `connect()`. */
  readonly createSocket: SocketFactory = () => {
    const { client, server } = socketPair();
    this.connectionCount++;
    const conn: EngineConn = { socket: server, principal: null, subs: new Map() };
    this.conns.add(conn);
    server.onmessage = (data) => this.onMessage(conn, data);
    server.onclose = () => this.conns.delete(conn);
    return client;
  };

  /** A fresh single-use ticket, as `POST /auth/ticket` would return. */
  issueTicket(): string {
    const ticket = `tkt_${++this.ticketCounter}`;
    this.tickets.add(ticket);
    return ticket;
  }

  get watermark(): string {
    return `${this.instanceId}.${this.changeSeq}`;
  }

  /** Engine subscriptions open right now, optionally for one topic key. */
  openSubscriptions(key?: string): number {
    let n = 0;
    for (const c of this.conns) for (const s of c.subs.values()) if (!key || s.key === key) n++;
    return n;
  }

  handle(method: string, handler: Handler): void {
    this.handlers.set(method, handler);
  }

  /** The next `method` executes and stores its receipt, then the connection drops unanswered. */
  loseNextResponse(method: string): void {
    this.loseResponse.add(method);
  }

  /** The next delta batch for topic `key` is numbered but never sent (a gap). */
  skipNextDelta(key: string): void {
    this.skipNext.add(key);
  }

  /** Stores and publishes an entity (validated by the builders, not here). */
  put(type: EntityType, value: object): void {
    const id = this.world.storeId(type, value);
    this.world.set(type, id, value as Record<string, unknown>);
    const ref = { type, id: this.world.refId(type, value) };
    this.commit([{ op: { op: "upsert", ref, value }, type, value }]);
  }

  remove(type: EntityType, id: string): void {
    const old = this.world.delete(type, id);
    if (!old) return;
    const ref = { type, id: this.world.refId(type, old) };
    this.commit([{ op: { op: "remove", ref }, type, value: old }]);
  }

  appendText(itemId: string, append: string): void {
    const item = this.world.get("item", itemId);
    if (!item) throw new Error(`no item ${itemId}`);
    this.world.set("item", itemId, { ...item, text: String(item.text) + append });
    this.commit([{ op: { op: "text", itemId, field: "text", append }, value: item }]);
  }

  /** Sends arbitrary ops to the subscriptions on `key` as one numbered batch (for odd payloads). */
  sendOps(key: string, ops: unknown[]): void {
    this.changeSeq++;
    this.forEachSub(key, (conn, subId, sub) => this.sendBatch(conn, subId, sub, ops));
  }

  /** `sub.resnapshot` to every subscription on `key`. */
  resnapshot(key: string, reason = "overflow"): void {
    this.forEachSub(key, (conn, subId, sub) =>
      this.notify(conn, "sub.resnapshot", {
        subId,
        reason,
        snapshot: this.world.snapshot(sub.ref),
        watermark: this.watermark,
      }),
    );
  }

  /** Closes every connection, as a crash or network drop would. */
  dropConnections(code = 1006, reason = "dropped"): void {
    for (const c of [...this.conns]) c.socket.close(code, reason);
  }

  /** A new engine process: new instanceId (so no catch-up), connections dropped. */
  restart(): void {
    this.dropConnections(1012, "restart");
    this.instanceId = `inst${Number(this.instanceId.slice(4)) + 1}`;
    this.ring.length = 0;
  }

  private commit(changes: Change[]): void {
    const seq = ++this.changeSeq;
    this.ring.push({ seq, changes });
    for (const conn of this.conns) {
      for (const [subId, sub] of conn.subs) {
        const ops = changes.filter((c) => this.world.inTopic(sub.ref, c)).map((c) => c.op);
        if (ops.length > 0) this.sendBatch(conn, subId, sub, ops);
      }
    }
  }

  private sendBatch(conn: EngineConn, subId: string, sub: EngineSub, ops: unknown[]): void {
    sub.n++;
    if (this.skipNext.delete(sub.key)) return;
    this.notify(conn, "sub.delta", { subId, n: sub.n, watermark: this.watermark, ops });
  }

  private forEachSub(key: string, fn: (c: EngineConn, subId: string, s: EngineSub) => void) {
    for (const conn of this.conns) {
      for (const [subId, sub] of conn.subs) if (sub.key === key) fn(conn, subId, sub);
    }
  }

  private onMessage(conn: EngineConn, data: string): void {
    const msg = JSON.parse(data) as { id: number; method: string; params: Record<string, unknown> };
    if (!conn.principal) {
      if (msg.method !== "hello") {
        this.fail(conn, msg.id, rpcError("HELLO_REQUIRED", "hello first"));
        conn.socket.close(4002, "hello required");
        return;
      }
      this.onHello(conn, msg.id, msg.params);
      return;
    }
    this.requests.push({ method: msg.method, params: msg.params });
    const out = this.dispatch(conn, msg.method, msg.params);
    if (out === null) return; // response deliberately lost
    if (out.error) this.fail(conn, msg.id, out.error);
    else this.reply(conn, msg.id, out.result);
  }

  private onHello(conn: EngineConn, id: number, params: unknown): void {
    const p = HelloParams.safeParse(params);
    if (!p.success) {
      this.fail(conn, id, rpcError("INVALID_PARAMS", "bad hello", { details: p.error.issues }));
      conn.socket.close(4002, "bad hello");
      return;
    }
    const auth = p.data.auth;
    if (auth.kind !== "ticket" || !this.tickets.delete(auth.ticket)) {
      this.fail(conn, id, rpcError("UNAUTHENTICATED", "bad or used ticket"));
      conn.socket.close(4001, "unauthenticated");
      return;
    }
    const protocol = negotiateProtocol(p.data.protocols, this.protocols);
    if (protocol === null) {
      const details = { supported: this.protocols };
      this.fail(conn, id, rpcError("PROTOCOL_UNSUPPORTED", "no common version", { details }));
      conn.socket.close(4003, "no common protocol");
      return;
    }
    conn.principal = `local:${this.world.hostId}`;
    const hello = helloResult(protocol, this.instanceId, this.world.hostId, this.capabilities);
    const engine = { ...hello.engine, doNotTrack: this.doNotTrack };
    this.reply(conn, id, { ...hello, engine });
  }

  private dispatch(
    conn: EngineConn,
    method: string,
    params: Record<string, unknown>,
  ): Outcome | null {
    if (method === "sub.open") return this.subOpen(conn, params);
    if (method === "sub.close") {
      conn.subs.delete(String(params.subId));
      return { result: {} };
    }
    if (!isMethod(method)) return { error: rpcError("METHOD_NOT_FOUND", method) };
    const parsed = paramsSchema(method).safeParse(params);
    if (!parsed.success) {
      return { error: rpcError("INVALID_PARAMS", method, { details: parsed.error.issues }) };
    }
    if (methodSpec(method).kind === "command") return this.command(conn, method, params);
    if (method === "thread.items") {
      const p = params as {
        threadId: string;
        beforeSeq?: number;
        limit?: number;
        itemIds?: string[];
      };
      if (p.itemIds) return { result: this.world.itemsById(p.threadId, p.itemIds) };
      return { result: this.world.itemsPage(p.threadId, p.beforeSeq, p.limit) };
    }
    return this.run(method, params, {}, () => {});
  }

  private subOpen(conn: EngineConn, params: Record<string, unknown>): Outcome {
    const ref = TopicRef.safeParse(params.topic);
    if (!ref.success) return { error: rpcError("INVALID_PARAMS", "bad topic") };
    const subId = `sub_${++this.subCounter}`;
    const sub: EngineSub = { ref: ref.data, key: topicKey(ref.data), n: 0 };
    const [inst, seqText] = String(params.since ?? "").split(".");
    const since = Number(seqText);
    if (inst === this.instanceId && Number.isInteger(since) && since <= this.changeSeq) {
      const deltas = this.ring
        .filter((r) => r.seq > since)
        .map((r) => ({
          ops: r.changes.filter((c) => this.world.inTopic(sub.ref, c)).map((c) => c.op),
          watermark: `${this.instanceId}.${r.seq}`,
        }))
        .filter((b) => b.ops.length > 0)
        .map((b) => ({ subId, n: ++sub.n, ...b }));
      conn.subs.set(subId, sub);
      return { result: { subId, mode: "catchUp", deltas, watermark: this.watermark } };
    }
    const snapshot = this.world.snapshot(ref.data);
    if (snapshot === null) return { error: rpcError("NOT_FOUND", sub.key) };
    conn.subs.set(subId, sub);
    return { result: { subId, mode: "snapshot", snapshot, watermark: this.watermark } };
  }

  private command(
    conn: EngineConn,
    method: string,
    params: Record<string, unknown>,
  ): Outcome | null {
    const cmd = params.cmd as { id: string; expectRev?: number };
    const args = params.args as Record<string, unknown>;
    const key = `${conn.principal}|${cmd.id}`;
    const hash = stableJson({ method, args, expectRev: cmd.expectRev });
    const earlier = this.receipts.get(key);
    if (earlier) {
      if (earlier.hash !== hash) return { error: rpcError("COMMAND_ID_REUSED", cmd.id) };
      const r = earlier.outcome.result as Record<string, unknown> | undefined;
      return r ? { result: { ...r, duplicate: true } } : earlier.outcome;
    }
    const spec = methodSpec(method as CommandName) as CommandSpec;
    if (expectRevRequired(spec.expectRev, args) && cmd.expectRev === undefined) {
      return { error: rpcError("INVALID_PARAMS", `${method} needs expectRev`) };
    }
    const revs: Record<string, number> = {};
    const outcome = this.run(method, args, revs, () => {
      if (cmd.expectRev === undefined || !spec.target) return;
      const id = targetIdOf(spec.target, args, (t, i) => this.world.get(t, i));
      const rev = id ? this.world.get(spec.target, id)?.rev : undefined;
      if (typeof rev === "number" && rev !== cmd.expectRev) {
        throw new FakeRpcError("REVISION_CONFLICT", "stale", { current: rev });
      }
    });
    // INTERNAL means no decision was made: nothing is stored and the same cmd.id may be retried.
    if (outcome.error?.data.code === "INTERNAL") return outcome;
    const stored: Outcome = outcome.error
      ? outcome
      : {
          result: {
            commandId: cmd.id,
            duplicate: false,
            appliedAt: TEST_TIME,
            watermark: this.watermark,
            revs,
            result: outcome.result,
          },
        };
    this.receipts.set(key, { hash, outcome: stored });
    this.executed.push({ method, commandId: cmd.id });
    if (this.loseResponse.delete(method)) {
      conn.socket.close(1006, "lost");
      return null;
    }
    return stored;
  }

  private run(
    method: string,
    args: Record<string, unknown>,
    revs: Record<string, number>,
    precheck: () => void,
  ): Outcome {
    const ctx: CommandContext = {
      engine: this,
      update: (type, id, patch) => {
        const old = this.world.get(type, id);
        if (!old) throw new FakeRpcError("NOT_FOUND", `no ${type} ${id}`);
        const rev = typeof old.rev === "number" ? old.rev + 1 : undefined;
        const next = { ...old, ...patch, ...(rev === undefined ? {} : { rev }) };
        this.put(type, next);
        if (rev !== undefined) revs[`${type}:${this.world.refId(type, next)}`] = rev;
      },
    };
    try {
      precheck();
      const handler = this.handlers.get(method);
      return { result: (handler ? handler(args, ctx) : undefined) ?? {} };
    } catch (err) {
      if (err instanceof FakeRpcError) {
        return { error: rpcError(err.code, err.message, { details: err.details }) };
      }
      return { error: rpcError("INTERNAL", String(err)) };
    }
  }

  private reply(conn: EngineConn, id: number, result: unknown): void {
    conn.socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }

  private fail(conn: EngineConn, id: number | null, error: unknown): void {
    conn.socket.send(JSON.stringify({ jsonrpc: "2.0", id, error }));
  }

  private notify(conn: EngineConn, method: string, params: unknown): void {
    conn.socket.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }
}
