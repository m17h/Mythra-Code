// A thread actor: one serialized mailbox per thread. Every change to a thread (a command, a
// provider event, a timer, a lease wake-up) is a step that reads the thread from one consistent
// snapshot, runs the lifecycle reducers, and commits one transaction. Effects with I/O run after
// the commit, through the runner.
import type {
  Binding,
  HostId,
  ItemId,
  Principal,
  QueueEntryId,
  RequestAnswer,
  RequestId,
  ThreadId,
  Turn,
  TurnId,
  TurnInput,
} from "@mythra/protocol";
import { leaseGroupOf } from "../delegation/lease-group.ts";
import type { TimerName } from "../lifecycle/types.ts";
import { GuardFailed } from "../store/errors.ts";
import type { Store, TransactionResult } from "../store/store.ts";
import { isResolved } from "./binding.ts";
import { notFound } from "./errors.ts";
import { announceFinished, type WorkEnded } from "./finished-work.ts";
import type { ActorIo } from "./io.ts";
import { applyLease } from "./leases.ts";
import type { EnginePorts } from "./ports.ts";
import { steerQueuedOutcome } from "./queue.ts";
import { Runner } from "./runner.ts";
import { Halted, iso, Mailbox } from "./support.ts";
import { turnEvent } from "./turns.ts";
import type { Tx } from "./tx.ts";
import { loadView, ThreadStep } from "./view.ts";

/** The command a step answers; its receipt commits with the step. */
export interface CommandMeta {
  principal: Principal;
  id: string;
  method: string;
  args: unknown;
  expectRev?: number;
}

export interface StepResult<T> {
  value: T;
  tx: Tx;
  commit: TransactionResult;
}

/** What an actor needs from the engine. */
export interface ActorHost {
  readonly store: Store;
  readonly ports: EnginePorts;
  readonly hostId: HostId;
  /** Commits, then publishes and runs the hooks (never for a duplicate). */
  commit(tx: Tx, cmd?: CommandMeta): Promise<TransactionResult>;
  gateOpen(): boolean;
  waitForLease(identity: string, threadId: ThreadId): void;
  wakeLeaseWaiters(identity: string): void;
  /** A turn ended because its provider refused the sign-in it ran on. */
  signInRefused(binding: Binding): void;
  log(message: string, err?: unknown): void;
}

const MAX_ATTEMPTS = 3;

export class ThreadActor implements ActorIo {
  readonly threadId: ThreadId;
  readonly runner: Runner;
  readonly #host: ActorHost;
  readonly #mailbox = new Mailbox();
  readonly #timers = new Map<TurnId, Set<() => void>>();

  constructor(host: ActorHost, threadId: ThreadId) {
    this.#host = host;
    this.threadId = threadId;
    this.runner = new Runner({
      io: this,
      threadId,
      step: (fn) => this.step(fn).then((r) => r.value),
      nextItemId: () => this.nextItemId(),
      streamClosed: (turnId) => this.#cancelTimers(turnId),
      log: (m, e) => host.log(m, e),
    });
  }

  get store(): Store {
    return this.#host.store;
  }

  get ports(): EnginePorts {
    return this.#host.ports;
  }

  log(message: string, err?: unknown): void {
    this.#host.log(message, err);
  }

  nextItemId(): ItemId {
    return this.ports.ids.next("ItemId");
  }

  /**
   * Runs `fn` as one step. Buffered stream text is flushed into it first. A lost revision race
   * (GuardFailed) re-runs the step on a fresh read; `fn` must not do I/O it can't repeat.
   */
  step<T>(fn: (s: ThreadStep) => T | Promise<T>, cmd?: CommandMeta): Promise<StepResult<T>> {
    return this.#mailbox.run(async () => {
      const stream = this.runner.stream;
      const taken = stream?.take() ?? null;
      try {
        for (let attempt = 1; ; attempt++) {
          const loaded = await loadView(this.store, this.threadId);
          if (!loaded) throw notFound("thread", this.threadId);
          const ids = this.ports.ids;
          const env = { hostId: this.#host.hostId, next: ids.next.bind(ids) };
          const s = new ThreadStep(loaded, env, iso(this.ports.clock.now()));
          if (stream) {
            stream.seed(s);
            // After a forced stop the turn is over: late text would stay "streaming" (I-T5).
            if (taken && s.view.activeTurn?.id === stream.turnId) stream.flushInto(s, taken);
          }
          try {
            const value = await fn(s);
            const tx = s.finish();
            const commit = await this.#host.commit(tx, cmd);
            if (commit.duplicate) {
              if (stream && taken) stream.restore(taken);
            } else {
              stream?.committed(s);
              if (s.endedChecks.length > 0) this.workEnded({ checks: s.endedChecks });
            }
            return { value, tx, commit };
          } catch (err) {
            if (err instanceof GuardFailed && attempt < MAX_ATTEMPTS) continue;
            throw err;
          }
        }
      } catch (err) {
        if (stream && taken) stream.restore(taken);
        throw err;
      }
    });
  }

  /** Waits for everything posted so far. */
  idle(): Promise<void> {
    return this.#mailbox.idle();
  }

  // ── ActorIo ─────────────────────────────────────────────────────────────────────────────────

  gateOpen(): boolean {
    return this.#host.gateOpen();
  }

  kick(): void {
    this.#post((s) => this.#kick(s));
  }

  begin(turnId: TurnId): void {
    this.runner.begin(turnId);
  }

  interrupt(): void {
    this.runner.interrupt();
  }

  dropSession(): void {
    this.runner.drop();
  }

  armTimer(turnId: TurnId, timer: TimerName, ms: number): void {
    if (timer !== "T_startAck" && timer !== "T_stopGrace") return;
    let set = this.#timers.get(turnId);
    if (!set) {
      set = new Set();
      this.#timers.set(turnId, set);
    }
    const cancel = this.ports.clock.setTimer(ms, () => {
      set.delete(cancel);
      this.#post(async (s) => {
        const t = s.view.activeTurn;
        if (t?.id === turnId) await turnEvent(s, this, t, { type: "timer", name: timer });
      });
    });
    set.add(cancel);
  }

  /** The turn's provider stream is over: its start and stop timers have nothing left to guard. */
  #cancelTimers(turnId: TurnId): void {
    for (const cancel of this.#timers.get(turnId) ?? []) cancel();
    this.#timers.delete(turnId);
  }

  respond(requestId: RequestId, answer: RequestAnswer): void {
    this.runner
      .respond(requestId, answer)
      .catch((err) => this.#host.log(`respond to ${requestId} failed`, err));
  }

  waitForLease(identity: string): void {
    this.#host.waitForLease(identity, this.threadId);
  }

  wakeLeaseWaiters(identity: string): void {
    this.#host.wakeLeaseWaiters(identity);
  }

  workEnded(ended: WorkEnded): void {
    if ("turn" in ended && ended.turn.error?.kind === "auth") {
      this.#host.signInRefused(ended.turn.binding);
    }
    this.#post((s) => announceFinished(this.store, s, ended));
  }

  /** Sends a steer once; a refusal shows as a notice (the input is not queued silently). */
  steer(input: TurnInput): void {
    this.runner.steerOutcome(input).then(
      (outcome) => {
        if (outcome === "accepted") return;
        this.#post((s) => {
          s.addItem({
            type: "notice",
            turnId: s.view.activeTurn?.id ?? null,
            notice: "info",
            text:
              outcome === "refused"
                ? "The provider didn't take the steer. Send it again as a new message."
                : "The provider didn't confirm the steer; it may still read it. Check before " +
                  "sending it again.",
          });
        });
      },
      (err) => this.#host.log("steer failed", err),
    );
  }

  steerQueued(entryId: QueueEntryId, turnId: TurnId, input: TurnInput): void {
    this.runner.steerOutcome(input, turnId).then(
      (outcome) => this.#post((s) => steerQueuedOutcome(s, this, entryId, outcome)),
      (err) => {
        this.#host.log("queued steer failed", err);
        this.#post((s) => steerQueuedOutcome(s, this, entryId, "unknown"));
      },
    );
  }

  /** Stops timers and provider I/O without writing anything more. */
  async halt(): Promise<void> {
    this.#mailbox.halt();
    for (const turnId of [...this.#timers.keys()]) this.#cancelTimers(turnId);
    await this.runner.halt();
  }

  #post(fn: (s: ThreadStep) => unknown): void {
    this.step(fn).catch((err) => {
      if (err instanceof Halted) return; // the engine stopped: nothing more is written
      this.#host.log(`thread ${this.threadId} step failed`, err);
    });
  }

  /** A sub-agent's run starts when it has a slot (I6), and keeps none while something else is missing. */
  async #kick(s: ThreadStep): Promise<void> {
    const t = s.view.activeTurn;
    if (t?.status !== "queued") return;
    const { lineage } = s.thread;
    if (lineage.kind !== "child") return this.#start(s, t);
    const { delegation } = this.ports.features;
    if (!s.thread.hold) {
      const ask = {
        turnId: t.id,
        threadId: s.thread.id,
        parentThreadId: lineage.parentThreadId,
        projectId: s.thread.projectId,
        byUser: t.origin === "user",
      };
      if (delegation.agentSlot?.(ask) === false) {
        const none = { leaseHeld: false, providerReady: false, dispatchGateOpen: false };
        await turnEvent(s, this, t, { type: "resources", agentSlot: false, ...none });
        return;
      }
      await this.#start(s, t);
    }
    if (s.view.activeTurn?.status === "queued") {
      s.tx.afterCommit(() => delegation.agentSlotFree?.(t.id));
    }
  }

  /** T2/T3: report which resources are ready; the lease is taken here (L1/L2) or waited for (L6). */
  async #start(s: ThreadStep, t: Turn): Promise<void> {
    if (s.thread.hold) return;
    const c = s.view.checkout;
    let leaseHeld = true;
    if (c && c.kind !== "conversationOnly") {
      if (!isResolved(c)) {
        leaseHeld = false; // the worktree is still being created; setup kicks again
      } else {
        const groupThreadId =
          s.thread.lineage.kind === "child"
            ? await leaseGroupOf(this.store, s.thread.id)
            : s.thread.id;
        const holder = { kind: "turn" as const, turnId: t.id, groupThreadId };
        const r = await applyLease(s, this.store, c, { type: "acquire", holder });
        if (r.effects.some((e) => e.type === "requesterWaits")) {
          leaseHeld = false;
          s.tx.afterCommit(() => this.waitForLease(c.identity));
        }
        for (const e of r.effects) {
          // L5: a check run holds the checkout. It's cancelled and releases; that wakes this turn.
          if (e.type !== "cancelCheck") continue;
          const ref = { checkRunId: e.checkRunId, threadId: s.thread.id };
          s.tx.afterCommit(() => this.ports.features.checks.supersede?.(ref));
        }
      }
    }
    const info = this.ports.providers.info(t.binding.provider);
    await turnEvent(s, this, t, {
      type: "resources",
      leaseHeld,
      providerReady: info?.status === "ready",
      dispatchGateOpen: this.gateOpen(),
    });
  }
}
