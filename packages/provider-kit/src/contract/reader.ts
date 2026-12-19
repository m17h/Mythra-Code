// Reading a turn's event stream step by step with deadlines, and the invariants every turn stream
// must hold whatever the provider. Used by the contract suite; the engine's tests can use it too.
import { type EventOf, NormalizedEvent, type NormalizedEventType } from "../events.ts";

export class TurnReader {
  readonly events: NormalizedEvent[] = [];
  readonly #it: AsyncIterator<NormalizedEvent>;
  #done = false;
  /** A read that outlived a deadline; the next read picks it up instead of losing its value. */
  #pending: Promise<IteratorResult<NormalizedEvent>> | null = null;

  constructor(stream: AsyncIterable<NormalizedEvent>) {
    this.#it = stream[Symbol.asyncIterator]();
  }

  get ended(): boolean {
    return this.#done;
  }

  /** Reads until an event of `type` (optionally matching `pred`) arrives; fails at the deadline. */
  async waitFor<T extends NormalizedEventType>(
    type: T,
    timeoutMs: number,
    pred: (e: EventOf<T>) => boolean = () => true,
  ): Promise<EventOf<T>> {
    const seen = this.events.find((e): e is EventOf<T> => e.type === type && pred(e as EventOf<T>));
    if (seen) return seen;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const e = await this.#next(deadline, `waiting for ${type}`);
      if (e === null) {
        throw new Error(`stream ended while waiting for ${type}; got ${describe(this.events)}`);
      }
      if (e.type === type && pred(e as EventOf<T>)) return e as EventOf<T>;
    }
  }

  /** Reads to the end of the stream and returns every event. */
  async finish(timeoutMs: number): Promise<NormalizedEvent[]> {
    const deadline = Date.now() + timeoutMs;
    while ((await this.#next(deadline, "waiting for the stream to end")) !== null) {}
    return this.events;
  }

  terminal(): EventOf<"turn.ended"> {
    const last = this.events[this.events.length - 1];
    if (last?.type !== "turn.ended") throw new Error(`no turn.ended; got ${describe(this.events)}`);
    return last;
  }

  async #next(deadline: number, what: string): Promise<NormalizedEvent | null> {
    if (this.#done) return null;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`timed out ${what}; got ${describe(this.events)}`)),
        Math.max(0, deadline - Date.now()),
      );
    });
    try {
      this.#pending ??= this.#it.next();
      const r = await Promise.race([this.#pending, timeout]);
      this.#pending = null;
      if (r.done) {
        this.#done = true;
        return null;
      }
      this.events.push(r.value);
      return r.value;
    } finally {
      clearTimeout(timer);
    }
  }
}

function describe(events: readonly NormalizedEvent[]): string {
  return `[${events.map((e) => e.type).join(", ")}]`;
}

/**
 * The invariants of a finished turn stream (lifecycle.md §2.2): every event is valid, exactly one
 * `turn.ended` and it's last, at most one `turn.started` and never after the end, tool updates
 * name a started tool, request ids are unique. Returns the problems found (empty = fine).
 */
export function turnStreamProblems(events: readonly NormalizedEvent[]): string[] {
  const problems: string[] = [];
  const tools = new Set<string>();
  const requests = new Set<string>();
  let started = 0;
  events.forEach((e, i) => {
    const valid = NormalizedEvent.safeParse(e);
    if (!valid.success) problems.push(`event ${i} (${e.type}) is invalid: ${valid.error.message}`);
    switch (e.type) {
      case "turn.started":
        started++;
        break;
      case "turn.ended":
        if (i !== events.length - 1) problems.push(`turn.ended at ${i} is not the last event`);
        break;
      case "tool.started":
        if (tools.has(e.itemId)) problems.push(`tool ${e.itemId} started twice`);
        tools.add(e.itemId);
        if (e.parentItemId !== undefined && !tools.has(e.parentItemId)) {
          problems.push(`tool ${e.itemId} names unknown parent ${e.parentItemId}`);
        }
        break;
      case "tool.updated":
      case "tool.completed":
        if (!tools.has(e.itemId)) problems.push(`${e.type} for unknown tool ${e.itemId}`);
        break;
      case "request.opened":
        if (requests.has(e.requestId)) problems.push(`request ${e.requestId} opened twice`);
        requests.add(e.requestId);
        break;
      default:
        break;
    }
  });
  if (started > 1) problems.push(`turn.started appears ${started} times`);
  const ends = events.filter((e) => e.type === "turn.ended").length;
  if (ends !== 1) problems.push(`turn.ended appears ${ends} times`);
  return problems;
}

/** The assistant text of a turn, joined from its deltas (or completed texts). */
export function assistantText(events: readonly NormalizedEvent[]): string {
  const completed = new Map<string, string>();
  const deltas = new Map<string, string>();
  for (const e of events) {
    if (e.type === "text.delta" && e.channel === "assistant") {
      deltas.set(e.itemId, (deltas.get(e.itemId) ?? "") + e.delta);
    } else if (e.type === "text.completed" && e.channel === "assistant") {
      completed.set(e.itemId, e.text);
    }
  }
  const ids = new Set([...deltas.keys(), ...completed.keys()]);
  return [...ids].map((id) => completed.get(id) ?? deltas.get(id) ?? "").join("");
}
