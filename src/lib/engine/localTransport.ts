/**
 * In-process `EngineTransport`: the first implementation of the engine
 * boundary, running inside the same webview as the task store.
 *
 * - `thread:<id>` streams come from `createThreadStreams` (task store diffs).
 * - The `registry` stream comes from an `EngineRegistrySource` when one is
 *   given (the thread registry store provides it); without one, subscribing
 *   to `registry` fails with `unsupported`.
 * - `command` dispatches to whichever handlers the current owner of thread
 *   logic registered. Handlers are looked up at call time, so the owner may
 *   add them to the same object later. An op with no handler is answered
 *   `rejected` / `unsupported` and does not consume its `opId`.
 * - A repeated `opId` never runs twice: the first call's result (or its
 *   pending promise) is returned again. Only settled receipts can expire. A
 *   handler that throws reports `uncertain`, because its effect is unknown.
 *
 * Subscription work is synchronous; the returned promises resolve
 * immediately. Events are delivered synchronously from store updates.
 */
import type {
  EngineCommand,
  EngineCommandHandler,
  EngineCommandHandlers,
  EngineCommandOp,
  EngineCommandResult,
  EngineError,
  EngineEventEnvelope,
  EngineRegistrySource,
  EngineSubscribeRequest,
  EngineSubscribeResult,
  EngineThreadRow,
  EngineTransport,
  RegistryEvent,
} from "./protocol";
import { createEventRing, createThreadStreams, EngineStreamError, type EventRing, type ThreadStreams, type ThreadStreamsOptions } from "./threadStream";
import { threadIdOfStream } from "./replica";

export const COMMAND_DEDUPE_LIMIT = 1024;
const REGISTRY_RING_FRAMES = 512;
const REGISTRY_RING_BYTES = 8 * 1024 * 1024;

export interface LocalEngineTransportOptions {
  registry?: EngineRegistrySource;
  handlers: EngineCommandHandlers;
  /** Supply to share streams with another consumer; owned (and disposed) by the caller then. */
  streams?: ThreadStreams;
  streamOptions?: ThreadStreamsOptions;
  dedupeLimit?: number;
}

export interface LocalEngineTransport extends EngineTransport {
  readonly streams: ThreadStreams;
  dispose(): void;
}

export class EngineTransportError extends Error {
  readonly code: string;
  constructor(error: EngineError) {
    super(error.message);
    this.name = "EngineTransportError";
    this.code = error.code;
  }
}

const rejected = (opId: string, code: string, message: string): EngineCommandResult => ({ opId, state: "rejected", error: { code, message } });

export function createLocalEngineTransport(options: LocalEngineTransportOptions): LocalEngineTransport {
  const registry = options.registry;
  const ownsStreams = !options.streams;
  const streams = options.streams ?? createThreadStreams({
    providerOf: registry ? (threadId) => registry.rows().find((row) => row.thread.id === threadId)?.provider : undefined,
    ...options.streamOptions,
  });
  const dedupeLimit = Math.max(1, options.dedupeLimit ?? COMMAND_DEDUPE_LIMIT);
  type Receipt = { op: EngineCommandOp; result: Promise<EngineCommandResult> };
  const running = new Map<string, Receipt>();
  const completed = new Map<string, Receipt>();
  const registryStream = registry ? createRegistryStream(registry) : null;

  // A slow provider write must not become eligible for a second delivery
  // just because other commands filled the completed receipt cache.
  const remember = (opId: string, op: EngineCommandOp, result: Promise<EngineCommandResult>) => {
    const receipt = { op, result };
    running.set(opId, receipt);
    void result.then(() => {
      if (running.get(opId) !== receipt) return;
      running.delete(opId);
      completed.set(opId, receipt);
      while (completed.size > dedupeLimit) completed.delete(completed.keys().next().value as string);
    });
  };

  return {
    streams,
    async command<Op extends EngineCommandOp>(command: EngineCommand<Op>): Promise<EngineCommandResult> {
      const opId = typeof command?.opId === "string" ? command.opId : "";
      if (!opId) return rejected(opId, "invalid_args", "Every engine command needs an operation id.");
      const previous = running.get(opId) ?? completed.get(opId);
      if (previous) {
        if (previous.op !== command.op) return rejected(opId, "invalid_args", "This operation id was already used for a different command.");
        // Refresh recency so an active retry loop keeps its answer.
        if (completed.delete(opId)) completed.set(opId, previous);
        return previous.result;
      }
      const handler = options.handlers[command.op] as EngineCommandHandler<Op> | undefined;
      if (!handler) return rejected(opId, "unsupported", `The engine does not handle ${String(command.op)} yet.`);
      const context = { opId, ...(command.opSeq !== undefined ? { opSeq: command.opSeq } : {}), origin: command.origin };
      // Install the receipt before invoking the handler. A synchronous store
      // subscriber can re-enter command(), and Stop and draft admission must
      // take effect in this call stack, before any pending provider callback.
      let settle!: (receipt: EngineCommandResult) => void;
      const result = new Promise<EngineCommandResult>((resolve) => { settle = resolve; });
      remember(opId, command.op, result);
      const uncertain = (error: unknown) => settle({ opId, state: "uncertain",
        error: { code: "provider_error", message: error instanceof Error ? error.message : String(error) } });
      try {
        void Promise.resolve(handler(command.args, context))
          .then((outcome) => settle({ ...outcome, opId }), uncertain);
      } catch (error) {
        uncertain(error);
      }
      return result;
    },
    async subscribe(request: EngineSubscribeRequest, onEvent: (event: EngineEventEnvelope) => void) {
      try {
        if (request.stream === "registry") {
          if (!registryStream) throw new EngineTransportError({ code: "unsupported", message: "No thread registry is attached to this engine yet." });
          return registryStream.subscribe(request.after, onEvent);
        }
        const threadId = threadIdOfStream(request.stream);
        if (!threadId) throw new EngineTransportError({ code: "invalid_args", message: "Unknown engine stream." });
        return streams.subscribe(threadId, request.after, onEvent);
      } catch (error) {
        if (error instanceof EngineStreamError) throw new EngineTransportError({ code: error.code, message: error.message });
        throw error;
      }
    },
    dispose() {
      registryStream?.dispose();
      if (ownsStreams) streams.dispose();
      running.clear();
      completed.clear();
    },
  };
}

/**
 * Registry stream over a source. Like thread streams, it exists only while it
 * has subscribers: the first subscriber attaches to the source and starts a
 * new epoch; the last one detaches and drops the ring.
 *
 * Assumes the source's contract: `rows()` already reflects every change it
 * has delivered, and changes are delivered synchronously after they apply.
 */
function createRegistryStream(source: EngineRegistrySource) {
  let live: { ring: EventRing; listeners: Set<(envelope: EngineEventEnvelope) => void>; detach: () => void } | null = null;

  const open = () => {
    const ring = createEventRing("registry", { maxFrames: REGISTRY_RING_FRAMES, maxBytes: REGISTRY_RING_BYTES });
    const listeners = new Set<(envelope: EngineEventEnvelope) => void>();
    const state = { ring, listeners, detach: () => {} };
    live = state;
    state.detach = source.subscribe((change) => {
      if (live !== state) return;
      const envelope = ring.push(change, registryEventBytes(change));
      for (const listener of [...listeners]) {
        try { listener(envelope); } catch (error) { console.error("Engine registry stream listener failed", error); }
      }
    });
    return state;
  };

  const close = () => {
    const state = live;
    live = null;
    state?.detach();
  };

  return {
    subscribe(after: EngineSubscribeRequest["after"], onEvent: (envelope: EngineEventEnvelope) => void): { result: EngineSubscribeResult; unsubscribe: () => void } {
      const state = live ?? open();
      const replay = after && after.epoch === state.ring.epoch ? state.ring.since(after.seq) : null;
      const result: EngineSubscribeResult = replay
        ? { epoch: state.ring.epoch, seq: state.ring.seq, replay }
        : { epoch: state.ring.epoch, seq: state.ring.seq, snapshot: { type: "registry.snapshot", threads: source.rows() } };
      const listener = (envelope: EngineEventEnvelope) => onEvent(envelope);
      state.listeners.add(listener);
      let active = true;
      return {
        result,
        unsubscribe: () => {
          if (!active) return;
          active = false;
          state.listeners.delete(listener);
          if (state.listeners.size === 0 && live === state) close();
        },
      };
    },
    dispose: close,
  };
}

function registryEventBytes(event: RegistryEvent): number {
  if (event.type === "thread.removed") return 128 + event.threadId.length * 2;
  if (event.type === "thread.upserted") return rowBytes(event.thread);
  return event.threads.reduce((total, row) => total + rowBytes(row), 0);
}

function rowBytes(row: EngineThreadRow): number {
  const thread = row.thread;
  return 512 + ((thread.name?.length ?? 0) + thread.preview.length + thread.cwd.length + (row.projectPath?.length ?? 0) + (row.worktreePath?.length ?? 0)) * 2;
}
