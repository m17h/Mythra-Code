// RFC 6455 framing for the engine's WebSocket server, on Node built-ins only (protocol.md §1.2).
// The protocol needs very little of WebSocket: text frames, ping/pong and close. No extensions are
// negotiated (so the reserved bits must be zero), client frames must be masked, and a message over
// the inbound limit is refused from its header, before its payload is buffered.
import { createHash } from "node:crypto";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export const OP = {
  continuation: 0x0,
  text: 0x1,
  binary: 0x2,
  close: 0x8,
  ping: 0x9,
  pong: 0xa,
} as const;

/** Close codes from RFC 6455 §7.4.1 that this server sends for frame-level problems. */
export const CLOSE = {
  normal: 1000,
  goingAway: 1001,
  protocolError: 1002,
  unsupportedData: 1003,
  abnormal: 1006,
  invalidPayload: 1007,
  tooBig: 1009,
} as const;

export function acceptKey(key: string): string {
  return createHash("sha1")
    .update(key + GUID)
    .digest("base64");
}

export type FrameEvent =
  | { kind: "text"; text: string }
  | { kind: "ping"; payload: Buffer }
  | { kind: "pong" }
  | { kind: "close"; code: number; reason: string }
  /** A protocol violation: close the connection with `code`. */
  | { kind: "fail"; code: number; reason: string };

/** Bytes received but not parsed yet; copies only what a header or a whole payload needs. */
class ByteQueue {
  #chunks: Buffer[] = [];
  length = 0;

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.#chunks.push(chunk);
    this.length += chunk.length;
  }

  /** The first `n` bytes (n ≤ length), without consuming them. */
  peek(n: number): Buffer {
    const first = this.#chunks[0] as Buffer;
    if (first.length >= n) return first.subarray(0, n);
    return Buffer.concat(this.#chunks, Math.min(n, this.length)).subarray(0, n);
  }

  /** Consumes and returns `n` bytes (n ≤ length). */
  take(n: number): Buffer {
    const out = Buffer.allocUnsafe(n);
    let filled = 0;
    while (filled < n) {
      const head = this.#chunks[0] as Buffer;
      const use = Math.min(head.length, n - filled);
      head.copy(out, filled, 0, use);
      filled += use;
      if (use === head.length) this.#chunks.shift();
      else this.#chunks[0] = head.subarray(use);
    }
    this.length -= n;
    return out;
  }
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

function decodeUtf8(bytes: Buffer): string | null {
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

/** Parses client frames. After a `fail` it ignores everything else. */
export class FrameParser {
  readonly #maxMessage: number;
  readonly #queue = new ByteQueue();
  #fragments: Buffer[] = [];
  #fragmentBytes = 0;
  #fragmentOp: number | null = null;
  #failed = false;

  constructor(maxMessageBytes: number) {
    this.#maxMessage = maxMessageBytes;
  }

  push(chunk: Buffer): FrameEvent[] {
    if (this.#failed) return [];
    this.#queue.push(chunk);
    const events: FrameEvent[] = [];
    for (;;) {
      const event = this.#next();
      if (event === null) break;
      if (event !== "frame") events.push(event);
      if (event !== "frame" && event.kind === "fail") {
        this.#failed = true;
        break;
      }
    }
    return events;
  }

  /** One frame: its event, "frame" for a fragment that completes nothing, or null for "need more". */
  #next(): FrameEvent | "frame" | null {
    const q = this.#queue;
    if (q.length < 2) return null;
    const h = q.peek(Math.min(q.length, 14));
    const b0 = h[0] as number;
    const b1 = h[1] as number;
    const fin = (b0 & 0x80) !== 0;
    const op = b0 & 0x0f;
    let len = b1 & 0x7f;
    let at = 2;
    if (len === 126) {
      if (h.length < 4) return null;
      len = h.readUInt16BE(2);
      at = 4;
    } else if (len === 127) {
      if (h.length < 10) return null;
      const high = h.readUInt32BE(2);
      if (high > 0) return fail(CLOSE.tooBig, "message too big");
      len = h.readUInt32BE(6);
      at = 10;
    }
    if ((b0 & 0x70) !== 0) return fail(CLOSE.protocolError, "reserved bits set");
    if ((b1 & 0x80) === 0) return fail(CLOSE.protocolError, "client frames must be masked");
    const control = op >= 0x8;
    if (control && (!fin || len > 125)) return fail(CLOSE.protocolError, "bad control frame");
    if (!control && op > OP.binary) return fail(CLOSE.protocolError, `unknown opcode ${op}`);
    if (op === OP.continuation && this.#fragmentOp === null) {
      return fail(CLOSE.protocolError, "continuation without a start");
    }
    if ((op === OP.text || op === OP.binary) && this.#fragmentOp !== null) {
      return fail(CLOSE.protocolError, "new message inside a fragmented one");
    }
    if (!control && this.#fragmentBytes + len > this.#maxMessage) {
      return fail(CLOSE.tooBig, "message too big");
    }
    if (q.length < at + 4 + len) return null;
    q.take(at);
    const mask = q.take(4);
    const payload = q.take(len);
    for (let i = 0; i < payload.length; i++) {
      payload[i] = (payload[i] as number) ^ (mask[i & 3] as number);
    }
    switch (op) {
      case OP.ping:
        return { kind: "ping", payload };
      case OP.pong:
        return { kind: "pong" };
      case OP.close:
        return closeEvent(payload);
      default:
        return this.#data(op, fin, payload);
    }
  }

  #data(op: number, fin: boolean, payload: Buffer): FrameEvent | "frame" {
    if (op !== OP.continuation) this.#fragmentOp = op;
    this.#fragments.push(payload);
    this.#fragmentBytes += payload.length;
    if (!fin) return "frame";
    const kind = this.#fragmentOp;
    const whole =
      this.#fragments.length === 1
        ? (this.#fragments[0] as Buffer)
        : Buffer.concat(this.#fragments, this.#fragmentBytes);
    this.#fragments = [];
    this.#fragmentBytes = 0;
    this.#fragmentOp = null;
    if (kind !== OP.text) return fail(CLOSE.unsupportedData, "text frames only");
    const text = decodeUtf8(whole);
    return text === null ? fail(CLOSE.invalidPayload, "invalid UTF-8") : { kind: "text", text };
  }
}

function fail(code: number, reason: string): FrameEvent {
  return { kind: "fail", code, reason };
}

function closeEvent(payload: Buffer): FrameEvent {
  if (payload.length === 0) return { kind: "close", code: CLOSE.normal, reason: "" };
  if (payload.length === 1) return fail(CLOSE.protocolError, "bad close frame");
  const reason = decodeUtf8(payload.subarray(2));
  if (reason === null) return fail(CLOSE.invalidPayload, "invalid UTF-8 in close reason");
  return { kind: "close", code: payload.readUInt16BE(0), reason };
}

/** The header of an unmasked server frame carrying `length` payload bytes. */
export function frameHeader(op: number, length: number): Buffer {
  let header: Buffer;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[1] = length;
  } else if (length < 0x10000) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeUInt32BE(Math.floor(length / 0x1_0000_0000), 2);
    header.writeUInt32BE(length >>> 0, 6);
  }
  header[0] = 0x80 | op;
  return header;
}

/** A close payload; the reason is cut to fit the 125-byte control frame on a code point. */
export function closePayload(code: number, reason: string): Buffer {
  let bytes = Buffer.from(reason, "utf8");
  if (bytes.length > 123) {
    let end = 123;
    while (end > 0 && ((bytes[end] as number) & 0xc0) === 0x80) end--;
    bytes = bytes.subarray(0, end);
  }
  const out = Buffer.alloc(2 + bytes.length);
  out.writeUInt16BE(code, 0);
  bytes.copy(out, 2);
  return out;
}
