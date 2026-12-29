// Ends a thread's provider process once nothing has used it for a while (lifecycle.md §2.3). The
// next message resumes the session in a new process, given what the old one had.
import { subAgentsAtWork } from "./finished-work.ts";
import type { ActorIo } from "./io.ts";
import type { LiveSession } from "./live-session.ts";
import { Halted } from "./support.ts";
import type { ThreadStep } from "./view.ts";

/**
 * How long a process stays with nothing to do. Longer than any provider keeps a prompt cache (about
 * an hour), so closing one never gives up a cache the next message could still have used.
 */
export const IDLE_CLOSE_MS = 65 * 60_000;

/** An idle session still works on something; one that can't say counts as working. */
export async function atWork({ opened: { session } }: LiveSession): Promise<boolean> {
  return session.backgroundWork ? session.backgroundWork().catch(() => true) : false;
}

export interface IdleHost {
  readonly io: ActorIo;
  /** The live session while no turn is starting or running on it. */
  idleSession(): LiveSession | null;
  step(fn: (s: ThreadStep) => unknown): Promise<unknown>;
  drop(): Promise<void>;
  log(message: string, err?: unknown): void;
}

export class IdleClose {
  readonly #host: IdleHost;
  #cancel: (() => void) | null = null;
  /** The last process closed this way has ended: only then may another open its session. */
  ended: Promise<void> = Promise.resolve();

  constructor(host: IdleHost) {
    this.#host = host;
  }

  /** The session is idle from now on. */
  arm(): void {
    this.cancel();
    if (!this.#host.idleSession()) return;
    this.#cancel = this.#host.io.ports.clock.setTimer(IDLE_CLOSE_MS, () => {
      this.#cancel = null;
      this.#due().catch((err) => {
        if (!(err instanceof Halted)) this.#host.log("closing an idle session failed", err);
      });
    });
  }

  /** The provider did something by itself: count from here. quirk: CLAUDE-019 */
  touch(): void {
    if (this.#cancel) this.arm();
  }

  cancel(): void {
    this.#cancel?.();
    this.#cancel = null;
  }

  /** Closes the session, or looks again after another whole wait if something still needs it. */
  async #due(): Promise<void> {
    const live = this.#host.idleSession();
    if (!live) return;
    const closed = !(await atWork(live)) && (await this.#host.step((s) => this.#close(s, live)));
    if (!closed && !this.#cancel) this.arm();
  }

  async #close(s: ThreadStep, live: LiveSession): Promise<boolean> {
    if (s.view.activeTurn || s.view.requests.length > 0) return false;
    if (await subAgentsAtWork(this.#host.io.store, s.thread.id)) return false;
    if (this.#host.idleSession() !== live) return false;
    const session = s.thread.providerSession;
    // A session no turn ever started on isn't the thread's: it just goes.
    if (session?.runtimeGeneration === live.generation) s.idleClosed(session);
    s.tx.afterCommit(() => {
      this.ended = this.#host.drop();
    });
    return true;
  }
}
