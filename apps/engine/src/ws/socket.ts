// One upgraded WebSocket connection over a raw socket: text in, text out, ping/pong, the close
// handshake and a heartbeat. `buffered` is what the socket hasn't flushed yet, which is what the
// session's backpressure (protocol.md §3.3) looks at.
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { acceptKey, CLOSE, closePayload, FrameParser, frameHeader, OP } from "./frames.ts";

export interface WsSocketOptions {
  maxMessageBytes: number;
  /** Ping after this long without hearing from the client; drop it after twice that. 0 = off. */
  heartbeatMs: number;
  /** How long to wait for the client's close frame before dropping the connection. */
  closeTimeoutMs?: number;
}

export interface WsHandlers {
  text(text: string): void;
  /** Once, when the connection is gone; `code` is 1006 when it ended without a close frame. */
  closed(code: number, reason: string): void;
  /** The socket flushed what it had buffered. */
  drain(): void;
}

/** Answers the upgrade request, or returns null after refusing a malformed one. */
export function upgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  options: WsSocketOptions,
  handlers: WsHandlers,
): WsSocket | null {
  const key = req.headers["sec-websocket-key"];
  const version = req.headers["sec-websocket-version"];
  const wantsWs = String(req.headers.upgrade ?? "").toLowerCase() === "websocket";
  if (!wantsWs || typeof key !== "string" || key.length === 0 || version !== "13") {
    refuse(socket, 400, "Bad Request");
    return null;
  }
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
  );
  return new WsSocket(socket, head, options, handlers);
}

/** Refuses an upgrade with a plain HTTP status and closes the socket. */
export function refuse(socket: Duplex, status: number, text: string): void {
  if (socket.writable) {
    socket.end(
      `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n\r\n`,
    );
  }
  setTimeout(() => socket.destroy(), 1_000).unref();
}

export class WsSocket {
  readonly #socket: Duplex;
  readonly #handlers: WsHandlers;
  readonly #parser: FrameParser;
  readonly #closeTimeoutMs: number;
  #state: "open" | "closing" | "closed" = "open";
  #closeInfo: { code: number; reason: string } | null = null;
  #heard = Date.now();
  #heartbeat: NodeJS.Timeout | null = null;

  constructor(socket: Duplex, head: Buffer, options: WsSocketOptions, handlers: WsHandlers) {
    this.#socket = socket;
    this.#handlers = handlers;
    this.#parser = new FrameParser(options.maxMessageBytes);
    this.#closeTimeoutMs = options.closeTimeoutMs ?? 2_000;
    if ("setNoDelay" in socket && typeof socket.setNoDelay === "function") socket.setNoDelay(true);
    socket.on("data", (chunk: Buffer) => this.#onData(chunk));
    socket.on("drain", () => this.#handlers.drain());
    socket.on("error", () => {});
    socket.on("close", () => this.#finish());
    if (options.heartbeatMs > 0) {
      const every = options.heartbeatMs;
      // Drop a connection only when a ping went a whole tick without any reply. Comparing quiet
      // time against a multiple of the interval dropped healthy idle clients when timer drift
      // pushed a ping-only client just past the limit.
      let pingSentAt: number | null = null;
      this.#heartbeat = setInterval(() => {
        const now = Date.now();
        if (pingSentAt !== null && this.#heard < pingSentAt) {
          this.terminate();
          return;
        }
        pingSentAt = null;
        if (now - this.#heard >= every / 2) {
          pingSentAt = now;
          this.#write(OP.ping, Buffer.alloc(0));
        }
      }, every);
      this.#heartbeat.unref();
    }
    // Bytes that came with the upgrade request; read once the caller holds this socket.
    if (head.length > 0) queueMicrotask(() => this.#onData(head));
  }

  get open(): boolean {
    return this.#state === "open";
  }

  /** Bytes written but not yet handed to the OS. */
  get buffered(): number {
    return this.#socket.writableLength;
  }

  /** Sends one text frame; returns the payload size in bytes (0 if the connection is closing). */
  send(text: string): number {
    if (this.#state !== "open") return 0;
    const payload = Buffer.from(text, "utf8");
    this.#write(OP.text, payload);
    return payload.length;
  }

  /** Starts the close handshake; the connection is dropped if the client doesn't answer. */
  close(code: number, reason: string): void {
    if (this.#state !== "open") return;
    this.#state = "closing";
    this.#closeInfo = { code, reason };
    this.#write(OP.close, closePayload(code, reason));
    this.#socket.end();
    setTimeout(() => this.#socket.destroy(), this.#closeTimeoutMs).unref();
  }

  terminate(): void {
    this.#socket.destroy();
  }

  #write(op: number, payload: Buffer): void {
    if (this.#socket.destroyed || !this.#socket.writable) return;
    this.#socket.cork();
    this.#socket.write(frameHeader(op, payload.length));
    if (payload.length > 0) this.#socket.write(payload);
    this.#socket.uncork();
  }

  #onData(chunk: Buffer): void {
    this.#heard = Date.now();
    for (const event of this.#parser.push(chunk)) {
      switch (event.kind) {
        case "text":
          if (this.#state === "open") this.#handlers.text(event.text);
          break;
        case "ping":
          if (this.#state === "open") this.#write(OP.pong, event.payload);
          break;
        case "pong":
          break;
        case "close":
          if (this.#state === "open") {
            // Echo the client's close, then hang up (RFC 6455 §5.5.1).
            this.#closeInfo = { code: event.code, reason: event.reason };
            this.#state = "closing";
            const echo = event.code === CLOSE.abnormal ? CLOSE.normal : event.code;
            this.#write(OP.close, closePayload(echo, ""));
            this.#socket.end();
            setTimeout(() => this.#socket.destroy(), this.#closeTimeoutMs).unref();
          } else {
            // The answer to our own close: the handshake is done.
            this.#socket.destroy();
          }
          return;
        case "fail":
          if (this.#state === "open") this.close(event.code, event.reason);
          else this.#socket.destroy();
          return;
      }
    }
  }

  #finish(): void {
    if (this.#state === "closed") return;
    this.#state = "closed";
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    const info = this.#closeInfo ?? { code: CLOSE.abnormal, reason: "" };
    this.#handlers.closed(info.code, info.reason);
  }
}
