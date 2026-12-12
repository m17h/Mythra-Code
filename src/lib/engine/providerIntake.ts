/**
 * Provider intake: the one place native Codex, Claude and Cursor events enter
 * the renderer and reach their routers (`routeCodexEvent`, `routeClaudeEvent`,
 * `routeCursorEvent`).
 *
 * The code moved here unchanged from the `useCodexEvents`, `useClaudeEvents`
 * and `useCursorEvents` hook bodies, which are now thin wrappers. What it keeps:
 *
 * - One subscription per provider for the intake's lifetime, on the same two
 *   host channels the native side emits (`<provider>-event` for single
 *   messages and `<provider>-events` for ordered batches).
 * - Context is read through getters at event time, never captured when the
 *   intake is created, so fresh callbacks and settings apply immediately
 *   without tearing down the subscription.
 * - The Codex runtime admission gate: events whose runtime identity is not
 *   yet known are deferred into a 512-entry early buffer, drained in order
 *   once `resolveRuntimeEpoch` settles; overflow is reported once.
 * - `countProviderEvents` at the same points as before (Codex per routed
 *   event after the disposed check; Claude and Cursor per received payload).
 * - A short retry window for failed subscriptions. Provider commands are never retried here.
 * - Unsubscribe on dispose, including a subscription that resolves after
 *   dispose. `start()` after `dispose()` subscribes again with fresh buffers,
 *   which is how React StrictMode's mount, unmount, mount cycle behaves.
 *
 * Claude and Cursor subscribe through a recovery gate. Native journal stamps
 * deduplicate replay and live delivery and identify gaps in the event stream.
 *
 * No React imports. Routers still write the task store and call `invoke`
 * themselves; only subscription goes through `EngineHost` for now.
 *
 * Live check (needs a dev build, `npm run desktop`; not run by the agent that
 * moved this code because a live build can raise provider sign-in prompts):
 * 1. Codex: send a prompt, approve a command, let it finish; send another and
 *    press Stop mid-stream. Streaming, approvals, stop and completion should
 *    match the previous build.
 * 2. Codex runtime restart: start a long Codex turn, restart the runtime from
 *    Settings (or switch runtime source), and send again. Output from the new
 *    runtime appears once its identity resolves; no "early-event buffer
 *    filled" error unless more than 512 events arrive before that.
 * 3. Claude and Cursor: the same prompt, approve, stop and complete pass.
 * 4. Reload the window during a Claude turn: the thread still settles (the
 *    recovered-event router returned by `useClaudeEvents` is used by
 *    `useThreadHealth`).
 * 5. Performance overlay: the provider event counter still increases at the
 *    same rate as before for each provider.
 */
import { routeClaudeEvent, type ClaudeEventContext } from "../claudeEvents";
import { routeCodexEvent, type CodexEventContext } from "../codexEvents";
import { routeCursorEvent, type CursorEventContext } from "../cursorEvents";
import { countProviderEvents } from "../performanceOverlay";
import type { ClaudeEvent } from "../claude";
import type { CodexEvent } from "../codex";
import type { CursorEvent } from "../cursor";
import { tauriEngineHost, type EngineHost, type EngineUnlisten } from "./host";
import type { ProviderJournalPosition } from "./protocol";
import { createCodexRecovery } from "./codexRecovery";
import { createJournalIntake } from "./providerRecovery";

/** Codex context plus the workspace runtime admission gate. */
export type CodexIntakeContext = CodexEventContext & {
  subscribeRuntime?: (detached: () => boolean) => Promise<EngineUnlisten>;
  recoverCutoff?: (instance: string, threadId: string, turnId: string) => boolean;
  admitRecoveredTurn?: (instance: string, threadId: string) => boolean;
  admitRuntimeEvent?: (event: CodexEvent) => boolean | "defer";
  resolveRuntimeEpoch?: (candidateInstance?: string) => Promise<void>;
};

export interface ProviderIntakeOptions {
  host?: EngineHost;
  /** Each getter is called at event time. Omit a provider to not subscribe to it. */
  codex?: () => CodexIntakeContext;
  claude?: () => ClaudeEventContext;
  cursor?: () => CursorEventContext;
}

export interface ProviderIntake {
  /**
   * Subscribes every configured provider. Resolves once each subscription is
   * attached or has failed; failures are reported through that provider's
   * `onError`, as before, and never reject. Calling it again while started
   * returns the same promise.
   */
  start(): Promise<void>;
  waitForCodexRecovery(threadId: string): Promise<void>;
  /** Routes a recovered or replayed Claude event exactly as a live one. */
  deliverClaude(event: ClaudeEvent): void;
  /** Routes a recovered or replayed Cursor event exactly as a live one. */
  deliverCursor(event: CursorEvent): void;
  /** Highest native journal position applied for the thread, if any was seen. */
  appliedJournalPosition(threadId: string): ProviderJournalPosition | undefined;
  /** Unsubscribes and drops buffered early events. `start()` may follow. */
  dispose(): void;
}

/** Bound bootstrap buffering while a Codex runtime identity is unresolved. */
const CODEX_EARLY_EVENT_LIMIT = 512;

interface IntakeSession {
  disposed: boolean;
  stops: EngineUnlisten[];
  cleanups: (() => void)[];
  ready: Promise<void>;
  codexReady?: Promise<void>;
  waitForTranscript?: (threadId: string) => Promise<void> | undefined;
  codexFailed?: boolean;
  unresolved: Set<string>;
}

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/**
 * Subscribes to a provider's single and batched channels. If the second
 * subscription fails, the first is removed so a retry never delivers every
 * event twice.
 */
async function listenProviderChannels<T>(
  host: EngineHost,
  single: string,
  batched: string,
  handler: (event: T) => void,
  count?: (events: number) => void,
): Promise<EngineUnlisten> {
  const stopSingle = await host.listen<T>(single, (event) => {
    count?.(1);
    handler(event);
  });
  try {
    const stopBatched = await host.listen<T[]>(batched, (events) => {
      count?.(events.length);
      for (const event of events) handler(event);
    });
    return () => {
      stopSingle();
      stopBatched();
    };
  } catch (reason) {
    stopSingle();
    throw reason;
  }
}

export function createProviderIntake(options: ProviderIntakeOptions): ProviderIntake {
  const host = options.host ?? tauriEngineHost;
  const applied = new Map<string, ProviderJournalPosition>();
  let session: IntakeSession | null = null;

  const noteJournalPosition = (event: { threadId?: unknown }) => {
    const { journalEpoch, journalSeq } = event as Partial<ProviderJournalPosition>;
    if (typeof journalEpoch !== "string" || typeof journalSeq !== "number" || !Number.isFinite(journalSeq)) return;
    if (typeof event.threadId !== "string") return;
    const previous = applied.get(event.threadId);
    // Sequence numbers compare only within one epoch; a new epoch replaces.
    if (previous && previous.journalEpoch === journalEpoch && previous.journalSeq >= journalSeq) return;
    applied.set(event.threadId, { journalEpoch, journalSeq });
  };

  const attach = async (
    current: IntakeSession,
    subscribe: () => Promise<EngineUnlisten>,
    onFailure: (reason: unknown) => void,
  ): Promise<void> => {
    // Only retry connecting the event channels. A failed second listen
    // removes the first before the next attempt. Never replay an RPC.
    const delays = [350, 1200, 3500];
    for (let attempt = 0; !current.disposed; attempt++) {
      try {
        const unlisten = await subscribe();
        if (current.disposed) unlisten();
        else current.stops.push(unlisten);
        return;
      } catch (reason) {
        if (current.disposed) return;
        if (attempt >= delays.length) {
          onFailure(reason);
          return;
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delays[attempt]);
          current.cleanups.push(() => { clearTimeout(timer); resolve(); });
        });
      }
    }
  };

  const startCodex = (current: IntakeSession, context: () => CodexIntakeContext): Promise<void> => {
    const recovery = createCodexRecovery(host, context, () => current.disposed, current.unresolved);
    const detached = new Promise<void>((resolve) => { current.cleanups.push(resolve); });
    current.waitForTranscript = (id) => {
      const pending = recovery.waitForTranscript(id);
      return pending && Promise.race([pending, detached]);
    };
    const route = (event: CodexEvent, live: CodexIntakeContext) => {
      if (recovery.alreadyRecovered(event)) return;
      routeCodexEvent(event, live);
      recovery.applied(event);
    };
    const earlyEvents: CodexEvent[] = [];
    let resolvingEpoch = false;
    let draining: Promise<void> | undefined;
    let overflowReported = false;
    current.cleanups.push(() => {
      earlyEvents.length = 0;
    });
    const drainEarlyEvents = async () => {
      if (resolvingEpoch) return;
      resolvingEpoch = true;
      try {
        while (!current.disposed && earlyEvents.length) {
          const event = earlyEvents.shift()!;
          let live = context();
          if (live.admitRuntimeEvent?.(event) === "defer") {
            await live.resolveRuntimeEpoch?.((event as CodexEvent & { runtimeInstance?: string }).runtimeInstance);
            live = context();
          }
          if (!current.disposed && (!live.admitRuntimeEvent || live.admitRuntimeEvent(event) === true)) route(event, live);
        }
      } catch (reason) {
        current.codexFailed = true;
        if (!current.disposed) context().onError(`Runtime event ownership could not be confirmed: ${errorText(reason)}`);
      } finally {
        resolvingEpoch = false;
      }
    };
    const deliver = (event: CodexEvent) => {
      if (current.disposed) return;
      const live = context();
      const admission = live.admitRuntimeEvent?.(event) ?? true;
      if (admission === false) return;
      if (admission === "defer" || resolvingEpoch || earlyEvents.length) {
        // Bound bootstrap buffering; an unavailable runtime must not retain
        // an unlimited stream while its native identity is unresolved.
        if (earlyEvents.length >= CODEX_EARLY_EVENT_LIMIT) {
          if (!overflowReported) live.onError("Runtime ownership is unresolved and its early-event buffer filled. Some output could not be applied; reopen the conversation to recover its saved history.");
          current.codexFailed = true;
          overflowReported = true;
          return;
        }
        earlyEvents.push(event);
        if (!resolvingEpoch) draining = drainEarlyEvents();
        return;
      }
      route(event, live);
    };
    // Listen first. Requests arriving or resolving during the snapshot win
    // over any older copy in the reply, including during epoch admission.
    let touched: Set<string> | null = new Set();
    const key = (event: CodexEvent, id: unknown) => JSON.stringify([event.runtimeInstance, id]);
    const subscription = () => listenProviderChannels<CodexEvent>(host, "codex-event", "codex-events", (event) => {
      if (current.disposed) return;
      countProviderEvents();
      recovery.observe(event);
      if (event.id !== undefined) touched?.add(key(event, event.id));
      if (event.method === "serverRequest/resolved") touched?.add(key(event, event.params?.requestId));
      deliver(event);
    });
    const failed = (reason: unknown) => {
      current.codexFailed = true;
      context().onError(`Mythra Code could not subscribe to runtime events: ${errorText(reason)}`);
    };
    const lifecycle = context().subscribeRuntime;
    return Promise.all([
      lifecycle && attach(current, () => lifecycle(() => current.disposed), failed),
      attach(current, subscription, failed),
    ]).then(async () => {
      if (current.disposed) return;
      const restored = recovery.start();
      try {
        const pending = await host.invoke<CodexEvent[]>("codex_pending_server_requests");
        for (const event of pending) {
          if (current.disposed) return;
          if (event.requestKey && !touched?.has(key(event, event.id))) deliver(event);
        }
      } catch {
        // The live router stays available on hosts without a request snapshot.
      } finally {
        touched = null;
      }
      if (!await restored) current.codexFailed = true;
      await draining;
    });
  };

  const deliverClaude = (event: ClaudeEvent) => {
    routeClaudeEvent(event, options.claude!());
    noteJournalPosition(event);
  };

  const deliverCursor = (event: CursorEvent) => {
    routeCursorEvent(event, options.cursor!());
    noteJournalPosition(event);
  };

  const startClaude = (current: IntakeSession, context: () => ClaudeEventContext): Promise<void> => {
    const journal = createJournalIntake("claude", host, context, deliverClaude);
    current.cleanups.push(journal.dispose);
    const subscription = () => listenProviderChannels<ClaudeEvent>(host, "claude-event", "claude-events", journal.accept, countProviderEvents);
    return attach(current, subscription, (reason) => {
      context().onError(`Mythra Code could not subscribe to Claude events: ${errorText(reason)}`);
    }).then(() => current.disposed ? undefined : journal.start());
  };

  const startCursor = (current: IntakeSession, context: () => CursorEventContext): Promise<void> => {
    const journal = createJournalIntake("cursor", host, context, deliverCursor);
    current.cleanups.push(journal.dispose);
    const subscription = () => listenProviderChannels<CursorEvent>(host, "cursor-event", "cursor-events", journal.accept, countProviderEvents);
    return attach(current, subscription, (reason) => {
      context().onError(`Mythra Code could not subscribe to Cursor events: ${String(reason)}`);
    }).then(() => current.disposed ? undefined : journal.start());
  };

  return {
    start() {
      if (session) return session.ready;
      const current: IntakeSession = { disposed: false, unresolved: new Set(), stops: [], cleanups: [], ready: Promise.resolve() };
      session = current;
      // Each subscribe call reaches `host.listen` synchronously, so listeners
      // attach in the same tick as `start()`, in this order.
      const attached: Promise<void>[] = [];
      if (options.codex) {
        current.codexReady = startCodex(current, options.codex);
        attached.push(current.codexReady);
      }
      if (options.claude) attached.push(startClaude(current, options.claude));
      if (options.cursor) attached.push(startCursor(current, options.cursor));
      current.ready = Promise.all(attached).then(() => undefined);
      return current.ready;
    },
    async waitForCodexRecovery(threadId) {
      // A remount may replace a subscription while its snapshot is in flight.
      while (session) {
        const current = session;
        await current.codexReady;
        if (session !== current) continue;
        if (current.codexFailed) throw new Error("Reload Mythra Code to reconnect to Codex.");
        if (current.unresolved.has(threadId)) throw new Error("The last Codex run could not be identified. Check the conversation before retrying.");
        const transcript = current.waitForTranscript?.(threadId);
        if (transcript) await transcript;
        if (session !== current) continue;
        return;
      }
      throw new Error("The workspace is disconnected.");
    },
    deliverClaude(event) {
      if (!options.claude) throw new Error("This provider intake has no Claude context.");
      deliverClaude(event);
    },
    deliverCursor(event) {
      if (!options.cursor) throw new Error("This provider intake has no Cursor context.");
      deliverCursor(event);
    },
    appliedJournalPosition(threadId) {
      const position = applied.get(threadId);
      return position ? { ...position } : undefined;
    },
    dispose() {
      const current = session;
      if (!current) return;
      session = null;
      current.disposed = true;
      for (const cleanup of current.cleanups) cleanup();
      for (const stop of current.stops) stop();
      current.stops.length = 0;
    },
  };
}
