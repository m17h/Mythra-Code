// One logical connection to the engine: WebSocket, `hello`, JSON-RPC request matching, and
// reconnect with backoff (protocol.md §1, §2). It knows nothing about commands or topics; the call
// and subscription layers hook in through `ConnectionHooks`.
import {
  CLIENT_PROTOCOLS,
  type HelloParams,
  HelloResult,
  WIRE_LIMITS,
  WS_CLOSE_CODES,
} from "@mythra/protocol";
import { CallError, clientError } from "./errors.ts";
import {
  defaultSocketFactory,
  SOCKET_OPEN,
  type SocketFactory,
  type SocketLike,
} from "./socket.ts";
import { type ClientLogger, type Lenient, type OnceLog, tolerantParse } from "./tolerant.ts";

export type ConnectionPhase =
  | "connecting"
  | "ready"
  | "reconnecting"
  /** No common protocol version. Final: the UI shows "Update this device". */
  | "versionMismatch"
  /** The ticket or device token was refused. Final until `reconnect()`. */
  | "unauthorized"
  | "closed";

export interface ConnectionStatus {
  phase: ConnectionPhase;
  /** Failed attempts since the last `ready`. */
  attempt: number;
  /** The `hello` result of the current (or last) session. */
  hello: Lenient<HelloResult> | null;
  /** From PROTOCOL_UNSUPPORTED: what the engine speaks. */
  engineProtocols?: number[];
  lastClose?: { code: number; reason: string };
  error?: string;
}

export type HelloAuth = HelloParams["auth"];

export interface BackoffOptions {
  initialMs?: number;
  maxMs?: number;
  factor?: number;
  /** 0..1: the share of each delay that is randomized. */
  jitter?: number;
}

export interface ConnectionOptions {
  /** The shell can restart the engine on a different port between attempts. */
  endpoint: () => Promise<{ url: string; auth: HelloAuth }>;
  client: { kind: HelloParams["client"]["kind"]; version: string; instanceId: string };
  /** Versions offered in `hello`, newest first. Default: this build's [N, N−1]. */
  protocols?: readonly number[];
  createSocket?: SocketFactory;
  backoff?: BackoffOptions;
  helloTimeoutMs?: number;
  random?: () => number;
}

export interface ConnectionHooks {
  onStatus(status: ConnectionStatus): void;
  onReady(hello: Lenient<HelloResult>): void;
  onDisconnected(): void;
  onNotification(method: string, params: unknown): void;
  /** An answer arrived; called before the request's own `done`. */
  onAnswer(): void;
}

export type Outcome = { ok: true; result: unknown } | { ok: false; error: CallError };

const FINAL_CLOSES: Record<number, "versionMismatch" | "unauthorized"> = {
  [WS_CLOSE_CODES.noCommonProtocol]: "versionMismatch",
  [WS_CLOSE_CODES.authFailed]: "unauthorized",
  [WS_CLOSE_CODES.deviceRevoked]: "unauthorized",
};

export class Connection {
  private status: ConnectionStatus = { phase: "connecting", attempt: 0, hello: null };
  private socket: SocketLike | null = null;
  private generation = 0;
  private nextId = 1;
  private readonly pending = new Map<number, (o: Outcome) => void>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private helloTimer: ReturnType<typeof setTimeout> | null = null;
  private everReady = false;

  private readonly opts: ConnectionOptions;
  private readonly hooks: ConnectionHooks;
  private readonly log: OnceLog;
  private readonly logger: ClientLogger;

  constructor(opts: ConnectionOptions, hooks: ConnectionHooks, log: OnceLog, logger: ClientLogger) {
    this.opts = opts;
    this.hooks = hooks;
    this.log = log;
    this.logger = logger;
  }

  get current(): ConnectionStatus {
    return this.status;
  }

  get isFinal(): boolean {
    const p = this.status.phase;
    return p === "versionMismatch" || p === "unauthorized" || p === "closed";
  }

  start(): void {
    void this.attempt();
  }

  /** Drops the current socket (if any) and connects again now, also after a final phase. */
  reconnect(): void {
    if (this.status.phase === "closed") return;
    this.teardown(1000, "reconnect");
    this.setStatus({ ...this.status, phase: this.everReady ? "reconnecting" : "connecting" });
    void this.attempt();
  }

  close(): void {
    this.teardown(1000, "client closed");
    this.setStatus({ ...this.status, phase: "closed" });
  }

  /**
   * Sends a request on the ready socket. `done` runs synchronously when the answer frame arrives,
   * before any later frame (so a `sub.open` result is applied before that subscription's deltas).
   * If the socket drops first, `done` gets DISCONNECTED.
   */
  send(method: string, params: unknown, done: (o: Outcome) => void): void {
    if (this.status.phase !== "ready" || !this.socket) {
      done({ ok: false, error: clientError("DISCONNECTED", "not connected") });
      return;
    }
    const id = this.nextId++;
    this.pending.set(id, done);
    this.socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  }

  private async attempt(): Promise<void> {
    const gen = ++this.generation;
    let auth: HelloAuth;
    let url: string;
    try {
      ({ url, auth } = await this.opts.endpoint());
    } catch (err) {
      if (gen !== this.generation || this.isFinal) return;
      this.scheduleRetry(`auth: ${String(err)}`);
      return;
    }
    if (gen !== this.generation || this.isFinal) return;
    let socket: SocketLike;
    try {
      socket = (this.opts.createSocket ?? defaultSocketFactory)(url);
    } catch (err) {
      this.scheduleRetry(`socket: ${String(err)}`);
      return;
    }
    this.socket = socket;
    const helloId = this.nextId++;
    socket.onopen = () => {
      if (gen !== this.generation) return;
      const params: HelloParams = {
        protocols: [...(this.opts.protocols ?? CLIENT_PROTOCOLS)],
        client: this.opts.client,
        auth,
      };
      socket.send(JSON.stringify({ jsonrpc: "2.0", id: helloId, method: "hello", params }));
      this.helloTimer = setTimeout(
        () => this.drop(gen, 4002, "hello timed out"),
        this.opts.helloTimeoutMs ?? WIRE_LIMITS.helloTimeoutMs * 2,
      );
    };
    socket.onmessage = (ev) => {
      if (gen === this.generation) this.onFrame(helloId, ev.data);
    };
    socket.onclose = (ev) => {
      if (gen === this.generation) this.onClose(ev.code, ev.reason);
    };
    socket.onerror = () => {
      // A close event always follows; it carries the code.
    };
  }

  private onFrame(helloId: number, data: unknown): void {
    let frame: {
      id?: unknown;
      method?: unknown;
      params?: unknown;
      result?: unknown;
      error?: unknown;
    };
    try {
      frame = JSON.parse(String(data));
    } catch {
      this.log.warnOnce("frame:json", "mythra client: engine sent a frame that isn't JSON");
      return;
    }
    if (frame === null || typeof frame !== "object") return;
    if (typeof frame.method === "string" && frame.id === undefined) {
      if (this.status.phase === "ready") this.hooks.onNotification(frame.method, frame.params);
      return;
    }
    if (frame.id === helloId) {
      this.onHello(frame.result, frame.error);
      return;
    }
    const done = typeof frame.id === "number" ? this.pending.get(frame.id) : undefined;
    if (!done) return;
    this.pending.delete(frame.id as number);
    this.hooks.onAnswer();
    if (frame.error !== undefined) done({ ok: false, error: CallError.fromWire(frame.error) });
    else done({ ok: true, result: frame.result });
  }

  private onHello(result: unknown, error: unknown): void {
    this.clearHelloTimer();
    if (error !== undefined) {
      const err = CallError.fromWire(error);
      if (err.code === "PROTOCOL_UNSUPPORTED") {
        const supported = (err.details as { supported?: unknown } | undefined)?.supported;
        this.finish("versionMismatch", err.message, {
          ...(Array.isArray(supported) ? { engineProtocols: supported as number[] } : {}),
        });
      } else if (err.code === "UNAUTHENTICATED") {
        this.finish("unauthorized", err.message);
      } else {
        this.drop(this.generation, 1000, `hello failed: ${err.code}`);
      }
      return;
    }
    const parsed = tolerantParse<Lenient<HelloResult>>(HelloResult, result, "hello", this.log);
    if (!parsed.ok) {
      this.logger.warn("mythra client: unreadable hello result", parsed.issues);
      this.drop(this.generation, 1000, "bad hello result");
      return;
    }
    const offered = this.opts.protocols ?? CLIENT_PROTOCOLS;
    if (!offered.includes(parsed.value.protocol as number)) {
      this.finish("versionMismatch", `engine chose protocol ${parsed.value.protocol}`);
      return;
    }
    this.everReady = true;
    this.setStatus({ phase: "ready", attempt: 0, hello: parsed.value });
    this.hooks.onReady(parsed.value);
  }

  private onClose(code: number, reason: string): void {
    this.clearHelloTimer();
    const wasReady = this.status.phase === "ready";
    this.socket = null;
    this.failPending();
    if (wasReady) this.hooks.onDisconnected();
    if (this.isFinal) return;
    const final = FINAL_CLOSES[code];
    if (final) {
      this.finish(final, reason || `closed with ${code}`, { lastClose: { code, reason } });
      return;
    }
    this.setStatus({ ...this.status, lastClose: { code, reason } });
    this.scheduleRetry(reason || `closed with ${code}`);
  }

  /** Closes the socket of `gen` as if the engine had closed it. */
  private drop(gen: number, code: number, reason: string): void {
    if (gen !== this.generation) return;
    const socket = this.socket;
    this.generation++;
    if (socket && socket.readyState === SOCKET_OPEN)
      socket.close(code === 1000 ? 1000 : 4000, reason);
    this.onClose(code, reason);
  }

  private finish(
    phase: "versionMismatch" | "unauthorized",
    error: string,
    extra: Partial<ConnectionStatus> = {},
  ): void {
    this.teardown(1000, phase);
    this.setStatus({ ...this.status, ...extra, phase, error });
  }

  private scheduleRetry(error: string): void {
    if (this.isFinal) return;
    const attempt = this.status.attempt + 1;
    this.setStatus({
      ...this.status,
      phase: this.everReady ? "reconnecting" : "connecting",
      attempt,
      error,
    });
    const b = this.opts.backoff ?? {};
    const base = Math.min(
      (b.initialMs ?? 250) * (b.factor ?? 2) ** (attempt - 1),
      b.maxMs ?? 10_000,
    );
    const jitter = b.jitter ?? 0.3;
    const delay = base * (1 - jitter + jitter * (this.opts.random ?? Math.random)());
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.attempt();
    }, delay);
  }

  private teardown(code: number, reason: string): void {
    this.generation++;
    this.clearHelloTimer();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const socket = this.socket;
    this.socket = null;
    const wasReady = this.status.phase === "ready";
    this.failPending();
    if (wasReady) this.hooks.onDisconnected();
    if (socket && socket.readyState <= SOCKET_OPEN) socket.close(code, reason);
  }

  private failPending(): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const done of pending) {
      done({ ok: false, error: clientError("DISCONNECTED", "connection lost") });
    }
  }

  private clearHelloTimer(): void {
    if (this.helloTimer) clearTimeout(this.helloTimer);
    this.helloTimer = null;
  }

  private setStatus(status: ConnectionStatus): void {
    this.status = status;
    this.hooks.onStatus(status);
  }
}
