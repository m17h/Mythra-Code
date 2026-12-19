// The fake provider's frame parser: raw frames (either direction) to normalized events. The live
// fake session and replay both run it, so a recorded fake fixture replays to the same events.
import { NormalizedEvent } from "../events.ts";
import type { RawFrame } from "../recorder.ts";
import type { FrameParser } from "../replay.ts";
import { TurnGuard } from "../turn-guard.ts";

export type ControlFrame =
  | {
      k: "ready";
      sessionId: string;
      model: string;
      version: string;
      billing: string;
      authLabel: string;
    }
  | { k: "openFailed"; code: string; message: string }
  | { k: "resumeFailed"; message: string }
  | { k: "steerRejected"; steerId: string };

export type Classified =
  | { kind: "event"; event: NormalizedEvent }
  | { kind: "unknownRequest"; requestId: string; method: string }
  | { kind: "control"; frame: ControlFrame }
  | { kind: "junk"; message: string };

const CONTROL = new Set(["ready", "openFailed", "resumeFailed", "steerRejected"]);

/** Classifies one stdout frame from the fake child. */
export function classifyFakeFrame(data: unknown): Classified {
  if (typeof data === "string")
    return { kind: "junk", message: `non-JSON line: ${data.slice(0, 200)}` };
  if (!data || typeof data !== "object") return { kind: "junk", message: "non-object frame" };
  const f = data as Record<string, unknown>;
  if (f.k === "ev") {
    const parsed = NormalizedEvent.safeParse(f.ev);
    return parsed.success
      ? { kind: "event", event: parsed.data }
      : { kind: "junk", message: `unrecognized event: ${JSON.stringify(f.ev).slice(0, 200)}` };
  }
  if (f.k === "req" && typeof f.id === "string") {
    return { kind: "unknownRequest", requestId: f.id, method: String(f.method) };
  }
  if (typeof f.k === "string" && CONTROL.has(f.k))
    return { kind: "control", frame: f as unknown as ControlFrame };
  return { kind: "junk", message: `unknown frame: ${JSON.stringify(f).slice(0, 200)}` };
}

export interface ParsedFrame {
  /** Events of the open turn, in order. */
  turn: NormalizedEvent[];
  /** Events outside any turn (unsolicited work, diagnostics between turns). */
  outside: NormalizedEvent[];
  control?: ControlFrame;
  /** An unknown request the session must deny (fail closed). */
  denyRequest?: { requestId: string; method: string };
}

export class FakeParser implements FrameParser {
  readonly guard = new TurnGuard();
  #lastStderr = "";

  /** Full detail for the live session. */
  parse(frame: RawFrame): ParsedFrame {
    if (frame.dir === "err") {
      const lines = String(frame.data).trim().split(/\r?\n/);
      this.#lastStderr = lines[lines.length - 1] ?? this.#lastStderr;
      return { turn: [], outside: [] };
    }
    if (frame.dir === "in") {
      const op = (frame.data as { op?: unknown } | null)?.op;
      if (op === "send") this.guard.begin();
      return { turn: [], outside: [] };
    }
    const c = classifyFakeFrame(frame.data);
    switch (c.kind) {
      case "control":
        return { turn: [], outside: [], control: c.frame };
      case "junk":
        // A garbage line never ends the run; it's surfaced and skipped.
        return this.#route([{ type: "diagnostic", level: "warn", message: c.message }]);
      case "unknownRequest":
        return {
          ...this.#route([
            { type: "request.unsupported", requestId: c.requestId, method: c.method },
          ]),
          denyRequest: { requestId: c.requestId, method: c.method },
        };
      case "event":
        return this.#route([c.event]);
    }
  }

  push(frame: RawFrame): NormalizedEvent[] {
    const p = this.parse(frame);
    return [...p.turn, ...p.outside];
  }

  end(): NormalizedEvent[] {
    return this.guard.abandon("processExited", this.crashMessage());
  }

  crashMessage(): string {
    return this.#lastStderr
      ? `The provider process exited during the turn: ${this.#lastStderr}`
      : "The provider process exited during the turn.";
  }

  #route(events: NormalizedEvent[]): ParsedFrame {
    return this.guard.route(events);
  }
}
