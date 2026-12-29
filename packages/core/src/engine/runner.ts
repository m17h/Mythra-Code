// The provider side of a thread actor: the live session, the start of a turn (start snapshot, open
// or reuse the session, billing check, writeBegin, send), and the event loop. Provider I/O happens
// here, outside the mailbox; only state transitions enter it, as steps.
//
// Delivery (lifecycle.md §3): `writeBegin` (delivery inFlight) commits before the first byte is
// written. A crash after that leaves the turn inFlight, and recovery marks it unresolved; nothing
// is ever resent on its own (I-D2).
import type {
  ItemId,
  ProviderId,
  RequestAnswer,
  RequestId,
  RequestPrompt,
  TurnId,
  TurnInput,
} from "@mythra/protocol";
import type { NormalizedEvent, ProviderError, TokenUsage, TurnImage } from "@mythra/provider-kit";
import { isProviderError } from "@mythra/provider-kit";
import { readTurnImages } from "../visuals/attachments.ts";
import { keepAllowed, sessionStarted } from "./account-session.ts";
import { isResolved } from "./binding.ts";
import { atWork, IdleClose } from "./idle-close.ts";
import type { ActorIo } from "./io.ts";
import { recordLeaseProcess } from "./leases.ts";
import { endSession, type LiveSession, openSession, wantedSession } from "./live-session.ts";
import { handleEvent, type PipelineHost, streamBroken, TurnStream } from "./pipeline.ts";
import { openRequestInStep, requestEvent } from "./requests.ts";
import type { SessionRecord } from "./session-record.ts";
import { type SteerOutcome, steerSession } from "./steer.ts";
import { startSnapshot } from "./turn-snapshots.ts";
import { turnEvent } from "./turns.ts";
import { loadView, type ThreadStep, type ThreadView } from "./view.ts";

export interface RunnerHost {
  readonly io: ActorIo;
  readonly threadId: string;
  step(fn: (s: ThreadStep) => unknown): Promise<unknown>;
  nextItemId(): ItemId;
  /** The provider stream of `turnId` ended (or broke); its timers can go. */
  streamClosed(turnId: TurnId): void;
  log(message: string, err?: unknown): void;
}

export class Runner implements PipelineHost {
  readonly #host: RunnerHost;
  #live: LiveSession | null = null;
  #record: SessionRecord | null = null;
  /** Sessions let go of whose processes may still be ending. */
  #closing: Promise<unknown> = Promise.resolve();
  #halted = false;
  /** Counts `renew`: a session that was being opened meanwhile isn't kept for another turn. */
  #renewals = 0;
  readonly #beginning = new Set<TurnId>();
  readonly #idle: IdleClose;
  stream: TurnStream | null = null;

  constructor(host: RunnerHost) {
    this.#host = host;
    this.#idle = new IdleClose({
      io: host.io,
      idleSession: () => {
        const live = this.#live;
        return live && !live.closed && !this.#halted && this.#beginning.size === 0 ? live : null;
      },
      step: (fn) => host.step(fn),
      drop: () => this.drop(),
      log: (m, e) => host.log(m, e),
    });
  }

  get io(): ActorIo {
    return this.#host.io;
  }

  step(fn: (s: ThreadStep) => unknown): Promise<unknown> {
    return this.#host.step(fn);
  }

  nextItemId(): ItemId {
    return this.#host.nextItemId();
  }

  /** What the last session opened was given (M3.6), and whether it is still the live one. */
  get session(): { record: SessionRecord; live: boolean } | null {
    const r = this.#record;
    if (!r) return null;
    const live = this.#live;
    return { record: r, live: !!live && !live.closed && live.generation === r.generation };
  }

  usageBase(next: TokenUsage): TokenUsage | null {
    const live = this.#live;
    if (!live) return null;
    const prev = live.usage;
    live.usage = next;
    return prev;
  }

  begin(turnId: TurnId): void {
    if (this.#beginning.has(turnId) || this.#halted) return;
    this.#beginning.add(turnId);
    this.#idle.cancel();
    this.#begin(turnId)
      .catch(async (err) => {
        this.#host.log(`turn ${turnId} failed to start`, err);
        // Without an end the turn would stay "starting", and its thread and folder busy, for good.
        if (!this.#halted) await this.#openFailed(turnId, err);
      })
      .catch((err) => this.#host.log(`turn ${turnId} could not be ended`, err))
      .finally(() => {
        this.#beginning.delete(turnId);
        this.#idle.arm();
      });
  }

  interrupt(): void {
    this.#live?.opened.session.interrupt().catch(() => {});
  }

  /** Lets go of the session now; resolves once its processes, and any dropped before, have ended. */
  async drop(): Promise<void> {
    const live = this.#live;
    this.#live = null;
    this.#idle.cancel();
    if (live) {
      endSession(live);
      const closed = live.opened.session.close().catch(() => {});
      this.#closing = Promise.all([this.#closing, closed]);
    }
    await this.#closing;
  }

  /**
   * Closes an idle session and waits for its process tree to end (a worktree about to be removed:
   * Windows can't delete a folder a process runs in). The next turn opens a new one.
   */
  closeIdle(): Promise<void> {
    return this.#beginning.size > 0 ? Promise.resolve() : this.drop();
  }

  /**
   * Sessions on `providers` (of one `account`) don't outlive their turn: an idle one closes, a busy
   * one isn't reused. With an account, its sign-in changed: work an idle session still has in the
   * background goes on until the next message.
   */
  async renew(providers: readonly ProviderId[], account?: string): Promise<void> {
    this.#renewals++;
    const live = this.#live;
    if (!live || !providers.includes(live.provider)) return;
    if (account !== undefined && live.account !== account) return;
    live.key = "";
    if (this.#beginning.size > 0 || (account !== undefined && (await atWork(live)))) return;
    if (this.#live === live) await this.closeIdle();
  }

  /** Stops all provider I/O without writing anything (engine stop or a simulated crash). */
  halt(): Promise<void> {
    this.#halted = true;
    this.stream?.close();
    return this.drop();
  }

  async #begin(turnId: TurnId): Promise<void> {
    const loaded = await loadView(this.io.store, this.#host.threadId);
    const v = loaded?.view;
    const t = v?.activeTurn;
    if (!v || !t || t.id !== turnId || t.status !== "starting" || t.delivery !== "notSent") return;
    // Attachments are read before anything is written, so a missing one fails as never sent.
    const images = await readTurnImages(this.io.ports.blobs, t.input.attachments).catch(
      (err: unknown) => this.#openFailed(turnId, err).then(() => null),
    );
    if (!images) return;
    let live: LiveSession;
    try {
      live = await this.#session(v);
    } catch (err) {
      if (this.#halted) return;
      await this.#openFailed(turnId, err);
      return;
    }
    const auth = live.opened.session.init.auth;
    if (auth.billing !== t.binding.billing) {
      // The running process bills differently from what the user chose: refuse before any byte.
      await this.step(async (s) => {
        const cur = s.view.activeTurn;
        if (cur?.id === turnId) {
          await turnEvent(s, this.io, cur, { type: "billingRefused", kind: "billingRefused" });
        }
      });
      return;
    }
    live.tools?.renew?.();
    const go = (await this.step((s) => this.#writeBegin(s, turnId, live))) === true;
    if (!go) return;
    await this.#send(turnId, t.input, images, t.binding.effort, live);
  }

  async #writeBegin(s: ThreadStep, turnId: TurnId, live: LiveSession): Promise<boolean> {
    const t = s.view.activeTurn;
    // A Stop while the session opened cancelled the turn (T7): nothing is sent.
    if (!t || t.id !== turnId || t.status !== "starting" || t.delivery !== "notSent") return false;
    const startSnapshotId = await startSnapshot(s, this.io, t);
    const sessionId = live.opened.session.init.sessionId;
    sessionStarted(s, this.io.ports.providers, t.binding, live.generation, live.opened);
    const base = {
      ...t,
      runtime: { generation: live.generation, sessionId },
      ...(startSnapshotId ? { startSnapshotId } : {}),
    };
    const next = await turnEvent(s, this.io, base, { type: "writeBegin" });
    if (next?.delivery !== "inFlight") return false;
    const c = s.view.checkout;
    const p = live.opened.process;
    if (p && c && c.kind !== "conversationOnly" && isResolved(c)) {
      recordLeaseProcess(s, c.identity, p);
    }
    return true;
  }

  async #send(
    turnId: TurnId,
    input: TurnInput,
    images: TurnImage[],
    effort: string | null,
    live: LiveSession,
  ): Promise<void> {
    const stream = new TurnStream(turnId, live.generation);
    this.stream = stream;
    try {
      let events: AsyncIterator<NormalizedEvent>;
      try {
        events = live.opened.session
          .send({
            text: input.text,
            ...(input.attachments ? { attachments: input.attachments } : {}),
            ...(images.length ? { images } : {}),
            ...(input.feedback ? { feedback: input.feedback } : {}),
            ...(input.skills ? { skills: input.skills } : {}),
            effort,
          })
          [Symbol.asyncIterator]();
      } catch (err) {
        if (isProviderError(err)) await this.#refused(stream, err);
        else await this.#sendFailed(stream, err, false);
        return;
      }
      let seen = false;
      try {
        while (!stream.ended) {
          const r = await events.next();
          if (r.done) break;
          seen = true;
          // The session ended with its turn, maybe before its process has: the next turn opens one.
          if (r.value.type === "turn.ended" && r.value.cause && this.#live === live) this.drop();
          await handleEvent(this, stream, r.value);
        }
      } catch (err) {
        if (!this.#halted) await this.#sendFailed(stream, err, seen);
        return;
      }
      if (!stream.ended && !this.#halted) await streamBroken(this, stream);
    } finally {
      stream.close();
      if (this.stream === stream) this.stream = null;
      this.#host.streamClosed(turnId);
    }
  }

  /** `busy` and `unsupported` prove nothing was written; anything else is a broken pipe. */
  #sendFailed(stream: TurnStream, err: unknown, seen: boolean): Promise<void> {
    if (!seen && (isProviderError(err, "busy") || isProviderError(err, "unsupported"))) {
      return this.#refused(stream, err);
    }
    return streamBroken(this, stream);
  }

  /** Nothing was written: `send` refused before it returned a stream, or the adapter says so. */
  async #refused(stream: TurnStream, err: ProviderError): Promise<void> {
    const message = err.code === "busy" ? "The provider was busy; nothing was sent." : err.message;
    const kind = err.code === "signedOut" ? "auth" : "protocol";
    stream.ended = true;
    await this.step(async (s) => {
      const t = s.view.activeTurn;
      if (t?.id !== stream.turnId) return;
      const event = {
        type: "startRejected",
        generation: stream.generation,
        errorKind: kind,
        provesNotAccepted: true,
      } as const;
      await turnEvent(s, this.io, t, event, { failure: { kind, message } });
    });
  }

  async #openFailed(turnId: TurnId, err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    await this.step(async (s) => {
      const t = s.view.activeTurn;
      if (t?.id !== turnId) return;
      if (isProviderError(err, "billingAmbiguous") || isProviderError(err, "signedOut")) {
        const kind = isProviderError(err, "signedOut") ? "auth" : "billingRefused";
        await turnEvent(
          s,
          this.io,
          t,
          { type: "billingRefused", kind },
          {
            failure: { kind, message },
          },
        );
        return;
      }
      // Nothing was written: the turn fails without a delivery question.
      const event = { type: "processExited", generation: t.runtime.generation } as const;
      await turnEvent(s, this.io, t, event, { failure: { kind: "crash", message } });
    });
  }

  /** The live session when it's what this turn needs (`wantedSession`), else a new one. */
  async #session(v: ThreadView): Promise<LiveSession> {
    const want = await wantedSession(this.io, v, (m, e) => this.#host.log(m, e));
    const cur = this.#live;
    if (cur && !cur.closed && cur.key === want.key) return cur;
    this.drop();
    // Two processes never write one session's transcript. quirk: CLAUDE-015
    await this.#idle.ended;
    const renewals = this.#renewals;
    const { live, record } = await openSession(this.io, v, want, {
      halted: () => this.#halted,
      active: () => this.#idle.touch(),
    });
    if (renewals !== this.#renewals) live.key = "";
    this.#record = record;
    this.#live = live;
    return live;
  }

  /** Delivers a claimed answer once; the outcome is recorded either way, never retried (R6/R7). */
  async respond(requestId: RequestId, answer: RequestAnswer): Promise<void> {
    const native = this.stream?.nativeRequests.get(requestId);
    const live = this.#live;
    // The agent's own `mythra_ask` call reads the answer from the request: nothing to hand over.
    let ok = this.stream?.asks.has(requestId) === true;
    if (native && live && !live.closed) {
      try {
        await live.opened.session.respond(native, answer);
        ok = true;
      } catch {
        ok = false;
      }
    }
    if (this.#halted) return;
    await this.step((s) => {
      const r = s.view.requests.find((x) => x.id === requestId);
      if (r) requestEvent(s, r, { type: ok ? "respondSucceeded" : "respondFailed" });
      if (ok && live) keepAllowed(s, live.generation, live.permissionMode, live.opened.session);
    });
    this.stream?.asked(requestId);
  }

  /** Raises a `mythra_ask` question on the running turn `turnId`; null once that turn is over. */
  async ask(turnId: TurnId, prompt: RequestPrompt): Promise<RequestId | null> {
    const stream = this.stream;
    if (stream?.turnId !== turnId || stream.ended) return null;
    const id = await this.step((s) => {
      const t = s.view.activeTurn;
      if (t?.id !== turnId || t.status !== "running") return null;
      const r = openRequestInStep(s, this.io, t, { prompt, options: [] });
      if (r) stream.asks.set(r.id, new Set());
      return r?.id ?? null;
    });
    return id as RequestId | null;
  }

  /** Until that question is answered or its turn ends, at most `ms`. */
  asked(id: RequestId, ms: number, signal?: AbortSignal): Promise<void> {
    const waiting = this.stream?.asks.get(id);
    if (!waiting || signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        waiting.delete(done);
        cancel();
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const cancel = this.io.ports.clock.setTimer(ms, done);
      waiting.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  /** The live session's steer reaches the model inside the running turn (subagents.md §4.3). */
  get midTurnSafe(): boolean {
    const live = this.#live;
    return !!live && !live.closed && live.opened.session.init.capabilities.steer.midTurnSafe;
  }

  /** Steers the running turn once (a write RPC, never retried); with `turnId`, only that turn. */
  async steerOutcome(input: TurnInput, turnId?: TurnId): Promise<SteerOutcome> {
    const live = this.#live;
    if (!live || live.closed) return "refused";
    if (turnId !== undefined && this.stream?.turnId !== turnId) return "refused";
    return steerSession(live.opened.session, input, this.io.ports.blobs);
  }
}
