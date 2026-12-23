// `connect()`: the client the desktop UI and the phone view use. It wires the connection, typed
// calls, topic subscriptions and the store together.
import { type MethodName, type TopicName, TopicRef, VisualCheckAsk } from "@mythra/protocol";
import { type CallArgs, type CallOptions, type CallResult, Calls } from "./calls.ts";
import { Connection, type ConnectionOptions, type HelloAuth } from "./connection.ts";
import { ItemPages } from "./paging.ts";
import { type ClientState, Store } from "./store.ts";
import { Subscriptions, type TopicSubscription } from "./subscriptions.ts";
import { type ClientLogger, OnceLog } from "./tolerant.ts";

export interface ConnectOptions extends Omit<ConnectionOptions, "client" | "endpoint"> {
  url: string;
  /** Called before every attempt. Tickets are single use. */
  auth: () => HelloAuth | Promise<HelloAuth>;
  /** `instanceId` defaults to a fresh UUID (one per tab or window). */
  client: Omit<ConnectionOptions["client"], "instanceId"> & { instanceId?: string };
  logger?: ClientLogger;
  /** Command id generator; UUID v4 by default. */
  uuid?: () => string;
  /**
   * How long a topic stays open after its last consumer leaves, so a quick unmount/remount (React
   * StrictMode, route changes) doesn't resnapshot. Default 1000 ms; 0 closes at once.
   */
  subscriptionGraceMs?: number;
  /**
   * Runs `apply` once, soon. Deltas that arrive before it runs are applied together, as one change
   * of the store, so a busy moment costs the UI one render. Default: at once.
   */
  schedule?: (apply: () => void) => void;
}

/** The desktop shell returns the URL and ticket together on every attempt. */
export type BootstrapOptions = Omit<ConnectOptions, "url" | "auth"> &
  Pick<ConnectionOptions, "endpoint">;

type NoParams = Record<never, never>;

/** Topic params as the caller writes them (protocol.md §3.4): plain id strings. */
interface TopicParamsMap extends Record<TopicName, object> {
  engine: NoParams;
  providers: NoParams;
  projects: NoParams;
  project: { projectId: string };
  desk: NoParams;
  task: { taskId: string };
  thread: { threadId: string };
  output: { outputId: string };
  usage: NoParams;
  settings: NoParams;
  relay: NoParams;
}
type TopicParams<T extends TopicName> = TopicParamsMap[T];

export interface MythraClient {
  /** For useSyncExternalStore: `getSnapshot` returns the same state until something changes. */
  readonly store: {
    getSnapshot(): ClientState;
    subscribe(listener: () => void): () => void;
  };
  call<M extends MethodName>(
    method: M,
    args: CallArgs<M>,
    opts?: CallOptions,
  ): Promise<CallResult<M>>;
  /** Opens (or shares) a topic subscription. Call `unsubscribe()` once per `subscribe`. */
  subscribe<T extends TopicName>(
    topic: T,
    ...params: keyof TopicParams<T> extends never ? [] : [TopicParams<T>]
  ): TopicSubscription;
  /**
   * Fetches the page of items before the oldest one held; with `downTo`, everything back to the item
   * at that `seq`. Needs the thread topic open.
   */
  loadOlderItems(threadId: string, limit?: number, downTo?: number): Promise<void>;
  /**
   * Lets go of a thread's older pages: the newest `keep` items stay (100 by default), and the rest
   * loads again with `loadOlderItems`. Does nothing until more than twice `keep` are held, so it can
   * be called on every change; nor while someone keeps them.
   */
  trimItems(threadId: string, keep?: number): void;
  /** Holds off `trimItems` for whoever needs the whole thread. Returns how to let go. */
  keepItems(threadId: string): () => void;
  /** Hears when the engine wants a picture of a page (`visual.check`); returns how to stop. */
  onVisualCheck(listener: (ask: VisualCheckAsk) => void): () => void;
  /** A fresh command id, for callers that want to keep it before sending (to re-send later). */
  newCommandId(): string;
  /** Reconnects now: after `unauthorized` (with a new ticket), or to skip the backoff wait. */
  reconnect(): void;
  close(): void;
}

const consoleLogger: ClientLogger = { warn: (m, d) => console.warn(m, d ?? "") };

export function connect(opts: ConnectOptions | BootstrapOptions): MythraClient {
  const logger = opts.logger ?? consoleLogger;
  const log = new OnceLog(logger);
  const uuid = opts.uuid ?? (() => globalThis.crypto.randomUUID());
  const client = { ...opts.client, instanceId: opts.client.instanceId ?? uuid() };
  const store = new Store({ phase: "connecting", attempt: 0, hello: null });

  const checkListeners = new Set<(ask: VisualCheckAsk) => void>();

  // The hooks are bound below; the connection doesn't call them before `start()`.
  let calls: Calls;
  let subs: Subscriptions;
  const conn = new Connection(
    {
      ...opts,
      client,
      endpoint:
        "endpoint" in opts
          ? opts.endpoint
          : async () => ({ url: opts.url, auth: await opts.auth() }),
    },
    {
      onStatus: (status) => {
        store.update((tx) => tx.setConnection(status));
        calls.onStatus(status);
      },
      onReady: () => subs.onReady(),
      onDisconnected: () => subs.onDisconnected(),
      onNotification: (method, params) => {
        if (method !== "visual.check") return subs.onNotification(method, params);
        const ask = VisualCheckAsk.safeParse(params);
        if (ask.success) for (const hear of checkListeners) hear(ask.data);
      },
      onAnswer: () => subs.flush(),
    },
    log,
    logger,
  );
  const lookup = (type: string, id: string) => {
    subs.flush(); // a command goes out with the newest revision received
    const { entities } = store.getSnapshot();
    return (entities as Record<string, ReadonlyMap<string, unknown>>)[type]?.get(id);
  };
  calls = new Calls(conn, lookup, log, logger, uuid);
  subs = new Subscriptions(conn, store, log, logger, {
    graceMs: opts.subscriptionGraceMs ?? 1000,
    schedule: opts.schedule ?? ((apply) => apply()),
  });

  const call = <M extends MethodName>(method: M, args: CallArgs<M>, o?: CallOptions) =>
    calls.call(method, args, o);

  const pages = new ItemPages(
    store,
    (args) => call("thread.items", args),
    (topic) => subs.has(topic),
  );
  subs.pages = pages;

  conn.start();

  return {
    store: { getSnapshot: store.getSnapshot, subscribe: store.subscribe },
    call,
    subscribe: (topic, ...params) => subs.acquire(TopicRef.parse({ ...(params[0] ?? {}), topic })),
    loadOlderItems: (threadId, limit, downTo) => pages.loadOlder(threadId, limit, downTo),
    trimItems: (threadId, keep) => pages.trim(threadId, keep),
    keepItems: (threadId) => pages.keep(threadId),
    onVisualCheck(listener) {
      checkListeners.add(listener);
      return () => checkListeners.delete(listener);
    },
    newCommandId: uuid,
    reconnect: () => conn.reconnect(),
    close: () => conn.close(),
  };
}
