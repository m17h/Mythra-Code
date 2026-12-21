// One JSON-RPC connection to one `cursor-agent acp` process. Requests get ids and (for everything
// but the prompt) deadlines; every frame in either direction goes through `tap` (recording and
// the parser), and every frame read goes to `onFrame`.
import { frameData, ProviderError, type ProviderProcess } from "@mythra/provider-kit";
import {
  classify,
  errorText,
  type Frame,
  type JsonObject,
  type RpcError,
  type RpcId,
} from "./wire.ts";

/** The agent answered with a JSON-RPC error: a definite reply, so the request was refused. */
export class RpcReplyError extends ProviderError {
  readonly rpc: RpcError;
  readonly method: string;
  constructor(method: string, rpc: RpcError) {
    super("protocol", `${method} failed: ${errorText(rpc)}`);
    this.rpc = rpc;
    this.method = method;
  }
}

/**
 * Deadlines per method. The prompt lasts the whole turn and has none: Stop or closing the session
 * ends it. Starting a session cold-starts its MCP servers, so it gets longer than a plain call.
 * quirk: CURSOR-015
 */
export function deadlineMs(method: string): number | null {
  switch (method) {
    case "session/prompt":
      return null;
    case "session/new":
    case "session/load":
      return 180_000;
    default:
      return 45_000;
  }
}

interface Pending {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  timer: NodeJS.Timeout | undefined;
}

export interface ConnectionOptions {
  proc: ProviderProcess;
  /** Every frame read, after the request it answers (if any) settled. */
  onFrame: (frame: Frame, data: unknown) => void;
  /** Every frame written (`in`) or read (`out`), in order. */
  tap?: (dir: "in" | "out", data: unknown) => void;
  /** A write failed: the owner decides whether the stream is still usable. */
  onWriteError?: (err: unknown) => void;
}

export class AcpConnection {
  readonly #o: ConnectionOptions;
  readonly #pending = new Map<RpcId, Pending>();
  #nextId = 1;
  #closedWhy: string | null = null;

  constructor(o: ConnectionOptions) {
    this.#o = o;
  }

  get closed(): boolean {
    return this.#closedWhy !== null;
  }

  /** Sends a request; rejects with `RpcReplyError`, or `closed`/`startTimeout` with no reply. */
  request<T>(method: string, params: JsonObject): Promise<T> {
    if (this.#closedWhy !== null) {
      return Promise.reject(
        new ProviderError("closed", `Cursor is gone (${this.#closedWhy}); ${method} not sent`),
      );
    }
    const id = this.#nextId++;
    const frame = { jsonrpc: "2.0", id, method, params };
    return new Promise<T>((resolve, reject) => {
      const limit = deadlineMs(method);
      const timer =
        limit === null
          ? undefined
          : setTimeout(() => {
              this.#settle(
                id,
                new ProviderError("startTimeout", `${method}: no reply within ${limit} ms`),
              );
            }, limit);
      timer?.unref();
      this.#pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject, timer });
      this.#o.tap?.("in", frame);
      this.#o.proc.write(`${JSON.stringify(frame)}\n`).catch((err: unknown) => {
        this.#settle(id, err instanceof Error ? err : new ProviderError("closed", String(err)));
        this.#o.onWriteError?.(err);
      });
    });
  }

  notify(method: string, params: JsonObject): void {
    if (this.#closedWhy !== null) return;
    const frame = { jsonrpc: "2.0", method, params };
    this.#o.tap?.("in", frame);
    this.#o.proc
      .write(`${JSON.stringify(frame)}\n`)
      .catch((err: unknown) => this.#o.onWriteError?.(err));
  }

  /** Answers a request the agent sent. */
  respond(id: RpcId, result: unknown): Promise<void> {
    return this.#reply({ jsonrpc: "2.0", id, result });
  }

  /** Refuses a request the agent sent, never with an empty result, which could read as consent. */
  respondError(id: RpcId, code: number, message: string): Promise<void> {
    return this.#reply({ jsonrpc: "2.0", id, error: { code, message } });
  }

  /** Feeds one stdout line. */
  handle(line: string): void {
    const data = frameData(line);
    const frame = classify(data);
    this.#o.tap?.("out", data);
    if (frame.kind === "response") {
      const p = this.#pending.get(frame.id);
      if (p) {
        this.#pending.delete(frame.id);
        clearTimeout(p.timer);
        if (frame.error) p.reject(new RpcReplyError(p.method, frame.error));
        else p.resolve(frame.result);
      }
    }
    this.#o.onFrame(frame, data);
  }

  /** The process is gone: every waiting request fails. Nothing is ever resent. */
  close(why: string): void {
    if (this.#closedWhy !== null) return;
    this.#closedWhy = why;
    for (const id of [...this.#pending.keys()]) {
      this.#settle(id, new ProviderError("closed", `Cursor exited (${why})`));
    }
  }

  #settle(id: RpcId, err: unknown): void {
    const p = this.#pending.get(id);
    if (!p) return;
    this.#pending.delete(id);
    clearTimeout(p.timer);
    p.reject(err);
  }

  #reply(frame: JsonObject): Promise<void> {
    if (this.#closedWhy !== null) {
      return Promise.reject(new ProviderError("closed", "Cursor is gone; the answer expired"));
    }
    this.#o.tap?.("in", frame);
    return this.#o.proc.write(`${JSON.stringify(frame)}\n`).catch((err: unknown) => {
      this.#o.onWriteError?.(err);
      throw err;
    });
  }
}
