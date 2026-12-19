// One JSON-RPC connection to one app-server process. Requests get ids and deadlines; every frame
// in either direction goes through `tap` (recording) and every frame read goes to `onFrame`, with
// the owner of the request a response answers, so the runtime can route it to the right session.
import { frameData, ProviderError, type ProviderProcess } from "@mythra/provider-kit";
import type { RequestId } from "./generated/index.ts";
import {
  classify,
  deadlineMs,
  type Frame,
  type JsonObject,
  malformedString,
  type RpcError,
  SAFE_READS,
} from "./wire.ts";

/**
 * A write whose outcome can't be known: the process died or stopped reading while it was in
 * flight. The server may have acted on it, so it must never be resent silently.
 * quirk: CODEX-001
 */
export class DeliveryUnknownError extends ProviderError {
  readonly deliveryUnknown = true;
  readonly method: string;
  constructor(method: string, why: string) {
    super("closed", `delivery unknown: ${method} was in flight when ${why}`);
    this.method = method;
  }
}

/** A safe read lost with its process; the supervisor sends it once more on the replacement. */
export class RetryableReadError extends ProviderError {
  readonly retryable = true;
  constructor(method: string, why: string) {
    super("closed", `${method} was lost when ${why}`);
  }
}

/** The server answered with a JSON-RPC error: a definite reply, so the request was refused. */
export class RpcReplyError extends ProviderError {
  readonly rpc: RpcError;
  readonly method: string;
  constructor(method: string, rpc: RpcError) {
    super("protocol", `${method} failed: ${rpc.message}`);
    this.rpc = rpc;
    this.method = method;
  }
}

export function isDeliveryUnknown(e: unknown): e is DeliveryUnknownError {
  return e instanceof DeliveryUnknownError;
}

interface Pending {
  method: string;
  owner: unknown;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  timer: NodeJS.Timeout | undefined;
}

export interface ConnectionOptions {
  proc: ProviderProcess;
  /** Every frame read, after its pending request (if any) settled. */
  onFrame: (frame: Frame, data: unknown, owner: unknown) => void;
  /** Every frame written (`in`) or read (`out`), for the recorder. */
  tap?: (dir: "in" | "out", data: unknown, owner: unknown) => void;
  /** Methods this connection refuses to send (shared mode's guard rails). */
  forbidden?: ReadonlySet<string>;
}

export class RpcConnection {
  readonly #o: ConnectionOptions;
  readonly #pending = new Map<RequestId, Pending>();
  #nextId = 1;
  #closedWhy: string | null = null;

  constructor(o: ConnectionOptions) {
    this.#o = o;
  }

  get closed(): boolean {
    return this.#closedWhy !== null;
  }

  /** Sends a request. Rejects with a definite error, `DeliveryUnknownError` or `RetryableReadError`. */
  request<T>(method: string, params: JsonObject, owner: unknown = null): Promise<T> {
    if (this.#o.forbidden?.has(method)) {
      return Promise.reject(new ProviderError("unsupported", `${method} is not allowed here`));
    }
    const bad = malformedString(params);
    if (bad !== null) {
      return Promise.reject(
        new ProviderError("protocol", `refusing to send malformed text to Codex: "${bad}"`),
      );
    }
    if (this.#closedWhy !== null) {
      return Promise.reject(
        SAFE_READS.has(method)
          ? new RetryableReadError(method, this.#closedWhy)
          : new ProviderError("closed", `Codex is gone (${this.#closedWhy}); ${method} not sent`),
      );
    }
    const id = this.#nextId++;
    const frame = { id, method, params };
    return new Promise<T>((resolve, reject) => {
      const limit = deadlineMs(method, params);
      const timer =
        limit === null
          ? undefined
          : setTimeout(() => this.#lose(id, `no reply within ${limit} ms`), limit);
      timer?.unref();
      this.#pending.set(id, {
        method,
        owner,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      this.#o.tap?.("in", frame, owner);
      this.#o.proc.write(`${JSON.stringify(frame)}\n`).catch((err: unknown) => {
        const why = err instanceof Error ? err.message : String(err);
        this.#lose(id, `the write failed (${why})`);
      });
    });
  }

  notify(method: string, params: JsonObject = {}): void {
    if (this.#closedWhy !== null) return;
    const frame = { method, params };
    this.#o.tap?.("in", frame, null);
    this.#o.proc.write(`${JSON.stringify(frame)}\n`).catch(() => {});
  }

  /** Answers a server request. */
  respond(id: RequestId, result: unknown, owner: unknown = null): Promise<void> {
    return this.#reply({ id, result }, owner);
  }

  /**
   * Answers a server request with an error, never `{}`: an empty result could read as consent.
   * quirk: CODEX-008
   */
  respondError(id: RequestId, message: string, owner: unknown = null): Promise<void> {
    return this.#reply({ id, error: { code: -32601, message } }, owner);
  }

  /** Feeds one stdout line. */
  handle(line: string): void {
    const data = frameData(line);
    const frame = classify(data);
    let owner: unknown = null;
    if (frame.kind === "response") {
      const p = this.#pending.get(frame.id);
      if (p) {
        owner = p.owner;
        this.#pending.delete(frame.id);
        clearTimeout(p.timer);
        if (frame.error) p.reject(new RpcReplyError(p.method, frame.error));
        else p.resolve(frame.result);
      }
    }
    this.#o.tap?.("out", data, owner);
    this.#o.onFrame(frame, data, owner);
  }

  /** The process is gone: every pending request fails, reads as retryable, writes as unknown. */
  close(why: string): void {
    if (this.#closedWhy !== null) return;
    this.#closedWhy = why;
    for (const id of [...this.#pending.keys()]) this.#lose(id, why);
  }

  /** Owner and method of each request still waiting, for tests and diagnostics. */
  pendingMethods(): string[] {
    return [...this.#pending.values()].map((p) => p.method);
  }

  #lose(id: RequestId, why: string): void {
    const p = this.#pending.get(id);
    if (!p) return;
    this.#pending.delete(id);
    clearTimeout(p.timer);
    // quirk: CODEX-001
    p.reject(
      SAFE_READS.has(p.method)
        ? new RetryableReadError(p.method, why)
        : new DeliveryUnknownError(p.method, why),
    );
  }

  #reply(frame: JsonObject, owner: unknown): Promise<void> {
    if (this.#closedWhy !== null) {
      return Promise.reject(new ProviderError("closed", "Codex is gone; the answer expired"));
    }
    this.#o.tap?.("in", frame, owner);
    return this.#o.proc.write(`${JSON.stringify(frame)}\n`);
  }
}
