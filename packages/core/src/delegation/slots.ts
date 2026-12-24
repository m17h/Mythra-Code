// How many sub-agents work at the same time (PLAN I6, decisions/0022): the user's limits for one
// thread and for this computer, and the project's own. A sub-agent's run needs a slot to start.
// Without one it stays queued (`waitingFor: "agentSlot"`) and starts, oldest first, when another
// ends or a limit is raised; nothing at work is ever stopped for it. A run the user starts in a
// sub-agent's thread takes a slot without waiting: they asked for it now.
//
// The table is in memory: after a restart nothing is at work, and what was queued waits for the user.
// Slots are given out in one place (`#fill`), one pass at a time, so a limit can't be passed by two
// runs starting together.
import {
  DEFAULT_SUBAGENTS_AT_ONCE,
  type SlotLimit,
  type SubagentsAtOnce,
  type ThreadId,
  type TurnId,
} from "@mythra/protocol";
import type { EngineCore } from "../engine/core.ts";
import type { SlotAsk } from "../engine/ports/features.ts";
import { loadSettings } from "../engine/rows.ts";
import type { Tx } from "../engine/tx.ts";
import { limitsFor } from "./profile.ts";

/** The limit a queued sub-agent waits for, and what it is. */
export interface SlotWait {
  limit: SlotLimit;
  most: number;
}

type Waiting = SlotAsk & { wait: SlotWait | null };

/** The limits in one thread: Settings', and the project's when that is smaller. Null: no limit. */
export async function atOnceIn(core: EngineCore, projectId: string): Promise<SubagentsAtOnce> {
  const { settings } = await loadSettings(core.store, core.worktreeRoots);
  const { perThread, machine } = settings.subagentsAtOnce ?? DEFAULT_SUBAGENTS_AT_ONCE;
  const own = (await limitsFor(core.ports.agentConfig, projectId)).maxActiveChildren;
  return {
    perThread: own === undefined ? perThread : Math.min(own, perThread ?? own),
    machine,
  };
}

export class AgentSlots {
  readonly #core: EngineCore;
  /** Runs with a slot, by turn; the value is the thread they work for. */
  readonly #working = new Map<TurnId, ThreadId>();
  #waiting: Waiting[] = [];
  #passes: Promise<void> = Promise.resolve();

  /** Told which limit holds a thread's queued run back, whenever that changes; null: none does. */
  readonly #tell: (threadId: ThreadId, limit: SlotLimit | null) => void;

  constructor(core: EngineCore, tell: (threadId: ThreadId, limit: SlotLimit | null) => void) {
    this.#core = core;
    this.#tell = tell;
    core.committed.add(this.#heard);
  }

  /** Whether the run may start now; if not, its thread is kicked once it may. */
  ask(a: SlotAsk): boolean {
    if (this.#working.has(a.turnId)) return true;
    if (a.byUser) {
      this.#working.set(a.turnId, a.parentThreadId);
      return true;
    }
    if (!this.#waiting.some((w) => w.turnId === a.turnId)) {
      this.#waiting.push({ ...a, wait: null });
      this.#look();
    }
    return false;
  }

  /** The run ended, or can't start yet for another reason: its slot, or its place, is free. */
  free(turnId: TurnId): void {
    const queued = this.#waiting.find((w) => w.turnId === turnId);
    if (queued) {
      this.#waiting = this.#waiting.filter((w) => w !== queued);
      this.#held(queued, null);
    }
    if (this.#working.delete(turnId) || queued) this.#look();
  }

  /** At work now, for one thread or in all. */
  working(parentThreadId?: string): number {
    if (parentThreadId === undefined) return this.#working.size;
    return [...this.#working.values()].filter((p) => p === parentThreadId).length;
  }

  waiting(parentThreadId: string): number {
    return this.#waiting.filter((w) => w.parentThreadId === parentThreadId).length;
  }

  /** What a sub-agent's queued run waits for; null when it isn't waiting for a slot. */
  async waitOf(childThreadId: ThreadId): Promise<SlotWait | null> {
    await this.#core.actor(childThreadId).idle(); // the run has asked
    await this.#passes; // and was looked at
    return this.#waiting.find((w) => w.threadId === childThreadId)?.wait ?? null;
  }

  close(): void {
    this.#core.committed.delete(this.#heard);
    this.#waiting = [];
  }

  /** A limit may have been raised. */
  readonly #heard = (tx: Tx): void => {
    if (this.#waiting.length && Object.keys(tx.revs).some((k) => k.startsWith("settings:"))) {
      this.#look();
    }
  };

  #look(): void {
    this.#passes = this.#passes
      .then(() => this.#fill())
      .catch((err) => this.#core.log("sub-agent slots", err));
  }

  async #fill(): Promise<void> {
    const limits = new Map<string, SubagentsAtOnce>();
    for (const w of [...this.#waiting]) {
      let l = limits.get(w.projectId);
      if (!l) {
        l = await atOnceIn(this.#core, w.projectId);
        limits.set(w.projectId, l);
      }
      if (!this.#waiting.includes(w)) continue; // it was stopped meanwhile
      this.#held(w, this.#full(w.parentThreadId, l));
      if (w.wait) continue;
      this.#waiting = this.#waiting.filter((x) => x !== w);
      this.#working.set(w.turnId, w.parentThreadId);
      this.#core.actor(w.threadId).kick();
    }
  }

  #held(w: Waiting, wait: SlotWait | null): void {
    const changed = w.wait?.limit !== wait?.limit;
    w.wait = wait;
    if (changed) this.#tell(w.threadId, wait?.limit ?? null);
  }

  #full(parentThreadId: string, l: SubagentsAtOnce): SlotWait | null {
    if (l.perThread !== null && this.working(parentThreadId) >= l.perThread) {
      return { limit: "thread", most: l.perThread };
    }
    if (l.machine !== null && this.working() >= l.machine) {
      return { limit: "machine", most: l.machine };
    }
    return null;
  }
}
