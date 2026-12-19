// Enforces the shape of one turn's event stream, for any adapter's parser: at most one
// `turn.started`, exactly one `turn.ended`, nothing after it. A start reply that arrives after the
// turn already ended is dropped (completion can beat the start reply). Events with no open turn
// are returned separately so the session can report them as unsolicited.
// quirk: CODEX-002, CLAUDE-022
import type { NormalizedEvent } from "./events.ts";

export interface Routed {
  turn: NormalizedEvent[];
  outside: NormalizedEvent[];
}

export class TurnGuard {
  #open = false;
  #started = false;

  get open(): boolean {
    return this.#open;
  }

  /** A send was written: the next events belong to a new turn. */
  begin(): void {
    this.#open = true;
    this.#started = false;
  }

  route(events: readonly NormalizedEvent[]): Routed {
    const out: Routed = { turn: [], outside: [] };
    for (const e of events) {
      if (!this.#open) {
        // A late start reply for a finished turn isn't news to anyone.
        if (e.type !== "turn.started") out.outside.push(e);
        continue;
      }
      if (e.type === "turn.started") {
        if (this.#started) continue;
        this.#started = true;
      }
      out.turn.push(e);
      if (e.type === "turn.ended") this.#open = false;
    }
    return out;
  }

  /**
   * Ends an open turn the provider never finished. `processExited` → failed/crash;
   * `sessionClosed` → interrupted (the engine closed it, e.g. after the stop grace).
   */
  abandon(cause: "processExited" | "sessionClosed", message: string): NormalizedEvent[] {
    if (!this.#open) return [];
    this.#open = false;
    return cause === "processExited"
      ? [{ type: "turn.ended", status: "failed", error: { kind: "crash", message }, cause }]
      : [{ type: "turn.ended", status: "interrupted", cause }];
  }
}
