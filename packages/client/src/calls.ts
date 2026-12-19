// Typed calls (protocol.md §4). Commands get a client UUID and, when the registry requires it, an
// expectRev. A call whose connection drops before the answer is re-sent on the next `ready` with the
// *same* params, so a command keeps its cmd.id and the engine answers from its stored receipt
// (`duplicate: true`), which is the result. Nothing is retried on an engine error, and stream
// commands are never re-sent (they have no receipt).
import {
  type ArgsOf,
  type CommandName,
  isMethod,
  type MethodName,
  methodSpec,
  type ParamsOf,
  type ResultOf,
  resultSchema,
} from "@mythra/protocol";
import type { Connection, ConnectionStatus, Outcome } from "./connection.ts";
import { CallError, clientError } from "./errors.ts";
import { type EntityLookup, recordRevs, resolveExpectRev } from "./revs.ts";
import { type ClientLogger, type Lenient, type OnceLog, tolerantParse } from "./tolerant.ts";

/** What the caller passes: command args before the envelope, or a query's params. */
export type CallArgs<M extends MethodName> = M extends CommandName ? ArgsOf<M> : ParamsOf<M>;
export type CallResult<M extends MethodName> = Lenient<ResultOf<M>>;

export interface CallOptions {
  /** Overrides the expectRev taken from the store. Commands only. */
  expectRev?: number;
  /** Re-sends an earlier command (same intent, same id). Commands only. */
  commandId?: string;
  /**
   * Gives up after this long, waiting for `ready` included. A command that times out may still have
   * been applied: re-send it with the same `commandId` to find out.
   */
  timeoutMs?: number;
}

interface Waiter {
  resolve(): void;
  reject(err: CallError): void;
}

export class Calls {
  /** Newest revisions seen in command results, "type:storeId" → rev. */
  readonly knownRevs = new Map<string, number>();
  private readonly waiters = new Set<Waiter>();

  private readonly conn: Connection;
  private readonly lookup: EntityLookup;
  private readonly log: OnceLog;
  private readonly logger: ClientLogger;
  private readonly uuid: () => string;

  constructor(
    conn: Connection,
    lookup: EntityLookup,
    log: OnceLog,
    logger: ClientLogger,
    uuid: () => string,
  ) {
    this.conn = conn;
    this.lookup = lookup;
    this.log = log;
    this.logger = logger;
    this.uuid = uuid;
  }

  onStatus(status: ConnectionStatus): void {
    if (status.phase === "ready") {
      for (const w of [...this.waiters]) w.resolve();
    } else if (this.conn.isFinal) {
      const err = clientError("CLIENT_CLOSED", `connection ${status.phase}`);
      for (const w of [...this.waiters]) w.reject(err);
    }
  }

  async call<M extends MethodName>(
    method: M,
    args: CallArgs<M>,
    opts: CallOptions = {},
  ): Promise<CallResult<M>> {
    if (!isMethod(method)) throw new CallError("METHOD_NOT_FOUND", `unknown method ${method}`);
    const spec = methodSpec(method);
    let params: unknown = args;
    if (spec.kind === "command") {
      const name = method as CommandName;
      const expectRev = resolveExpectRev(name, args, opts.expectRev, this.lookup, this.knownRevs);
      params = {
        cmd: {
          id: opts.commandId ?? this.uuid(),
          ...(expectRev === undefined ? {} : { expectRev }),
        },
        args,
      };
    }
    const deadline = opts.timeoutMs === undefined ? null : Date.now() + opts.timeoutMs;
    for (;;) {
      await this.whenReady(deadline);
      const outcome = await this.withDeadline(
        new Promise<Outcome>((resolve) => this.conn.send(method, params, resolve)),
        deadline,
      );
      if (outcome.ok) {
        if (spec.kind === "command") {
          recordRevs(this.knownRevs, (outcome.result as { revs?: unknown } | null)?.revs);
        }
        return this.parseResult(method, outcome.result);
      }
      if (outcome.error.code === "DISCONNECTED" && spec.kind !== "stream") continue;
      throw outcome.error;
    }
  }

  private parseResult<M extends MethodName>(method: M, result: unknown): CallResult<M> {
    const parsed = tolerantParse<CallResult<M>>(
      resultSchema(method),
      result,
      `result ${method}`,
      this.log,
    );
    if (parsed.ok) return parsed.value;
    // The call happened; failing it now would invite a blind retry. Hand back what came.
    this.logger.warn(`mythra client: unreadable ${method} result`, parsed.issues);
    return result as CallResult<M>;
  }

  private whenReady(deadline: number | null): Promise<void> {
    if (this.conn.current.phase === "ready") return Promise.resolve();
    if (this.conn.isFinal) {
      return Promise.reject(clientError("CLIENT_CLOSED", `connection ${this.conn.current.phase}`));
    }
    const wait = new Promise<void>((resolve, reject) => {
      const w: Waiter = {
        resolve: () => {
          this.waiters.delete(w);
          resolve();
        },
        reject: (err) => {
          this.waiters.delete(w);
          reject(err);
        },
      };
      this.waiters.add(w);
    });
    return this.withDeadline(wait, deadline);
  }

  private withDeadline<T>(p: Promise<T>, deadline: number | null): Promise<T> {
    if (deadline === null) return p;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(clientError("TIMEOUT", "call timed out")),
        Math.max(0, deadline - Date.now()),
      );
      p.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  }
}
