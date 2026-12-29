// The engine core: owns the store, the publish bus, the thread actors and the global lane, and
// commits every transaction. Changes are published only after their transaction commits, and the
// transaction's after-commit hooks (provider I/O, timers, wake-ups) run only then.
import {
  type Binding,
  type HostId,
  MAIN_ACCOUNT,
  ProviderId,
  type ThreadId,
} from "@mythra/protocol";
import type { LiveTrees } from "../evidence/live-trees.ts";
import { withFreshness } from "../evidence/read.ts";
import type { Store, TransactionResult } from "../store/store.ts";
import { VisualChecks } from "../visuals/check.ts";
import { type ActorHost, type CommandMeta, ThreadActor } from "./actor.ts";
import { checkRev } from "./errors.ts";
import { featureLease } from "./feature-leases.ts";
import { RecentlyFinished } from "./finished-work.ts";
import type { EnginePorts, FeatureHost, FeaturePort } from "./ports.ts";
import { PublishBus } from "./publish.ts";
import { loadSettings, type WorktreeRoots } from "./rows.ts";
import { readTopic } from "./snapshots.ts";
import { iso, Mailbox } from "./support.ts";
import { putSettings, Tx } from "./tx.ts";

export type EngineState = "ready" | "draining" | "stopped";

export interface CoreOptions {
  store: Store;
  ports: EnginePorts;
  hostId: HostId;
  /** The files of the checkouts clients have open (evidence/live-trees.ts). */
  trees: LiveTrees;
  worktreeRoots: WorktreeRoots;
  /** Where chats' private folders go (chats.ts): beside the data folder, never inside it. */
  chatsRoot: string;
  maxPendingBytes?: number;
  log: (message: string, err?: unknown) => void;
}

/** The receipt result of an applied command: what a duplicate gets back. */
export interface AppliedReceipt {
  r: unknown;
  revs: Record<string, number>;
}

export class EngineCore implements ActorHost {
  readonly store: Store;
  readonly ports: EnginePorts;
  readonly hostId: HostId;
  readonly trees: LiveTrees;
  readonly worktreeRoots: WorktreeRoots;
  readonly chatsRoot: string;
  readonly bus: PublishBus;
  /** Pictures of pages, asked of the connected windows. */
  readonly checks: VisualChecks;
  /** Commands that aren't about one thread (projects, settings, thread creation). */
  readonly global = new Mailbox();
  readonly log: (message: string, err?: unknown) => void;
  state: EngineState = "ready";
  /** Each hears every transaction right after its changes were published (evidence, findings). */
  readonly committed = new Set<(tx: Tx) => void>();
  readonly #finished = new RecentlyFinished();
  readonly #actors = new Map<ThreadId, ThreadActor>();
  readonly #waiters = new Map<string, Set<ThreadId>>();
  #halted = false;

  constructor(o: CoreOptions) {
    this.store = o.store;
    this.ports = o.ports;
    this.hostId = o.hostId;
    this.trees = o.trees;
    this.worktreeRoots = o.worktreeRoots;
    this.chatsRoot = o.chatsRoot;
    this.log = o.log;
    this.checks = new VisualChecks(o.ports.clock);
    const ctx = {
      store: o.store,
      hostId: o.hostId,
      trees: o.trees,
      worktreeRoots: o.worktreeRoots,
      providers: o.ports.providers,
      features: o.ports.features,
      finished: this.#finished,
    };
    this.committed.add((tx) => this.#finished.committed(tx));
    this.bus = new PublishBus((ref) => readTopic(ctx, ref), {
      ...(o.maxPendingBytes === undefined ? {} : { maxPendingBytes: o.maxPendingBytes }),
    });
  }

  actor(threadId: ThreadId): ThreadActor {
    let a = this.#actors.get(threadId);
    if (!a) {
      a = new ThreadActor(this, threadId);
      if (this.#halted) void a.halt();
      this.#actors.set(threadId, a);
    }
    return a;
  }

  /** The thread's actor if one exists; a read never creates one. */
  peekActor(threadId: ThreadId): ThreadActor | undefined {
    return this.#actors.get(threadId);
  }

  gateOpen(): boolean {
    return this.state === "ready";
  }

  async commit(tx: Tx, cmd?: CommandMeta): Promise<TransactionResult> {
    if (!cmd && tx.writes.length === 0 && tx.changes.length === 0) {
      // An internal step that changed nothing (a stale timer, a no-op flush): no transaction.
      this.#runHooks(tx);
      const at = iso(this.ports.clock.now());
      return { duplicate: false, appliedAt: at, watermark: "", changes: [], result: null };
    }
    const receipt: AppliedReceipt = { r: tx.result, revs: tx.revs };
    const r = await this.store.transact({
      ...(cmd && {
        command: {
          principal: cmd.principal.id,
          id: cmd.id,
          method: cmd.method,
          args: cmd.args,
          ...(cmd.expectRev === undefined ? {} : { expectRev: cmd.expectRev }),
        },
      }),
      outcome: "applied",
      writes: tx.writes,
      changes: tx.changes,
      result: cmd ? receipt : null,
      at: iso(this.ports.clock.now()),
    });
    if (r.duplicate) return r;
    this.bus.publish(r.changes.map((c, i) => ({ ...c, routes: tx.routes[i] ?? [] })));
    for (const heard of this.committed) heard(tx);
    this.#runHooks(tx);
    return r;
  }

  #runHooks(tx: Tx): void {
    for (const hook of tx.hooks) {
      try {
        const p = hook();
        if (p) p.catch((err) => this.log("after-commit hook failed", err));
      } catch (err) {
        this.log("after-commit hook failed", err);
      }
    }
  }

  waitForLease(identity: string, threadId: ThreadId): void {
    let set = this.#waiters.get(identity);
    if (!set) {
      set = new Set();
      this.#waiters.set(identity, set);
    }
    set.add(threadId);
  }

  wakeLeaseWaiters(identity: string): void {
    const set = this.#waiters.get(identity);
    if (!set) return;
    this.#waiters.delete(identity);
    for (const threadId of set) this.actor(threadId).kick();
  }

  /**
   * The `providers` topic hears the last detection, queued turns retry T2, and the usage feature
   * learns who bills what now (plan limits, M3.37).
   */
  async publishProviders(): Promise<void> {
    const tx = new Tx();
    for (const id of ProviderId.options) {
      const value = this.ports.providers.info(id);
      if (value) tx.change({ op: "upsert", ref: { type: "provider", id }, value }, ["providers"]);
    }
    await this.commit(tx);
    this.ports.features.usage.providersChanged?.();
    const rows = await this.store.all<{ id: ThreadId }>(
      "SELECT thread_id AS id FROM turns WHERE status = 'queued'",
    );
    for (const { id } of rows) this.actor(id).kick();
  }

  /**
   * A provider refused a sign-in during a turn: it's looked at again, so Settings and the composer
   * say what the turn found out. Nothing is signed in or sent by that.
   */
  signInRefused({ provider, billing, account }: Binding): void {
    if (billing !== "subscription") return;
    const { accounts, refresh } = this.ports.providers;
    void (async () => {
      if (account && account !== MAIN_ACCOUNT) await accounts?.refresh(provider, account);
      else await refresh?.(provider);
      if (!this.#halted) await this.publishProviders();
    })().catch((err) => this.log("looking at a refused sign-in failed", err));
  }

  /** What feature ports get to write and publish outside a command (ports.ts). */
  featureHost(): FeatureHost {
    return {
      store: this.store,
      hostId: this.hostId,
      ports: this.ports,
      commit: async (tx) => {
        await this.commit(tx);
      },
      touchSettings: async (tx, expectRev, at) => {
        const { settings, stored } = await loadSettings(this.store, this.worktreeRoots);
        checkRev(settings.rev, expectRev);
        putSettings(tx, settings, stored, this.hostId, at);
      },
      lease: (req) => featureLease(this, req),
      thread: async (threadId, fn) => (await this.actor(threadId).step(fn)).value,
      withFreshness: (threadId, r) => withFreshness(this, threadId, r),
      renewSessions: async (providers, account) => {
        const actors = [...this.#actors.values()];
        await Promise.all(actors.map((a) => a.runner.renew(providers, account)));
      },
      checksSettled: (threadId, passed) =>
        this.ports.features.delegation.checksSettled?.({ threadId, passed }),
      log: this.log,
    };
  }

  /** Each distinct feature port once (one object may serve several keys). */
  featurePorts(): FeaturePort[] {
    return [...new Set<FeaturePort>(Object.values(this.ports.features))];
  }

  /** Resolves once every actor's mailbox has drained what was posted so far. */
  async settle(): Promise<void> {
    await this.global.idle();
    await Promise.all([...this.#actors.values()].map((a) => a.idle()));
  }

  /** Stops every actor, timer and provider session without writing anything more. */
  async halt(): Promise<void> {
    this.#halted = true;
    this.state = "stopped";
    this.global.halt();
    await Promise.all([...this.#actors.values()].map((a) => a.halt()));
  }
}
