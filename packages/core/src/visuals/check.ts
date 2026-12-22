// A picture of a page for the agent that made it (`mythra_show`'s `check`). A page is drawn by the app,
// so the app takes the picture: the engine asks every connected window (`visual.check`), and the first
// answer counts (`visual.checked`). Nothing is stored, and nothing is asked again: with no window, or
// none that answers in time, the agent hears that instead.
import { randomUUID } from "node:crypto";
import {
  VISUAL_CHECK,
  type VisualCheckAsk,
  type VisualCheckFacts,
  type VisualMode,
} from "@mythra/protocol";
import type { ClockPort } from "../engine/ports/basics.ts";

export type CheckOutcome = { pngBase64: string; facts: VisualCheckFacts } | { failed: string };

/** Tells every connected window; returns how many heard it. */
export type CheckListener = (ask: VisualCheckAsk) => number;

export class VisualChecks {
  readonly #clock: ClockPort;
  readonly #waiting = new Map<string, (o: CheckOutcome) => void>();
  /** Set by whatever holds the connections (apps/engine). */
  listener: CheckListener = () => 0;

  constructor(clock: ClockPort) {
    this.#clock = clock;
  }

  ask(
    v: Omit<VisualCheckAsk, "checkId" | "mode"> & { mode?: VisualMode | undefined },
  ): Promise<CheckOutcome> {
    const { mode, ...rest } = v;
    const checkId = randomUUID();
    return new Promise((resolve) => {
      const done = (o: CheckOutcome) => {
        cancel();
        this.#waiting.delete(checkId);
        resolve(o);
      };
      const cancel = this.#clock.setTimer(VISUAL_CHECK.waitMs, () =>
        done({ failed: "No picture: Mythra's window didn't answer in time. The page is shown." }),
      );
      this.#waiting.set(checkId, done);
      const heard = this.listener({ ...rest, checkId, ...(mode ? { mode } : {}) });
      if (heard === 0)
        done({ failed: "No picture: no Mythra window is open right now. The page is saved." });
    });
  }

  /** A window's answer; one that is late, or second, is dropped. */
  answer(checkId: string, o: CheckOutcome): void {
    this.#waiting.get(checkId)?.(o);
  }
}
