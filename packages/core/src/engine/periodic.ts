// Background upkeep: a pass some time after start, then again and again, one at a time.
import type { EngineCore } from "./core.ts";

export interface Periodic {
  /** No more passes; waits for the one in progress. */
  stop(): Promise<void>;
}

export function periodic(
  core: Pick<EngineCore, "log"> & { ports: Pick<EngineCore["ports"], "clock"> },
  name: string,
  when: { firstAfterMs: number; everyMs: number },
  pass: () => Promise<unknown>,
): Periodic {
  let stopped = false;
  let running: Promise<unknown> = Promise.resolve();
  let cancel = core.ports.clock.setTimer(when.firstAfterMs, tick);
  function tick(): void {
    if (stopped) return;
    running = pass()
      .catch((err) => core.log(`${name} failed`, err))
      .finally(() => {
        if (!stopped) cancel = core.ports.clock.setTimer(when.everyMs, tick);
      });
  }
  return {
    async stop() {
      stopped = true;
      cancel();
      await running;
    },
  };
}
