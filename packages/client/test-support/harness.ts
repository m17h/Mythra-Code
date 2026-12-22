// Connecting a real client to a FakeEngine, and waiting on its store without sleeps.
import { type ConnectOptions, connect, type MythraClient } from "../src/client.ts";
import type { ClientState, EntityOf } from "../src/store.ts";
import type { FakeEngine } from "./fake-engine.ts";

export interface FakeConnection {
  client: MythraClient;
  /** Everything the client logged through its logger. */
  warnings: string[];
}

/** A client on `engine` with fresh tickets, near-zero backoff and no subscription grace. */
export function connectToFake(
  engine: FakeEngine,
  overrides: Partial<ConnectOptions> = {},
): FakeConnection {
  const warnings: string[] = [];
  const client = connect({
    url: "ws://fake-engine/ws",
    auth: () => ({ kind: "ticket", ticket: engine.issueTicket() }),
    client: { kind: "test", version: "0.0.0-test" },
    createSocket: engine.createSocket,
    backoff: { initialMs: 1, maxMs: 4, jitter: 0 },
    subscriptionGraceMs: 0,
    logger: { warn: (m) => warnings.push(m) },
    ...overrides,
  });
  return { client, warnings };
}

/** Resolves with the state once `pred` holds; rejects after `timeoutMs`. */
export function waitFor(
  client: MythraClient,
  pred: (s: ClientState) => boolean,
  timeoutMs = 2000,
): Promise<ClientState> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const s = client.store.getSnapshot();
      if (!pred(s)) return false;
      clearTimeout(timer);
      unsubscribe();
      resolve(s);
      return true;
    };
    const timer = setTimeout(() => {
      unsubscribe();
      reject(
        new Error(
          `waitFor timed out; state: ${JSON.stringify(client.store.getSnapshot().connection)}`,
        ),
      );
    }, timeoutMs);
    const unsubscribe = client.store.subscribe(check);
    check();
  });
}

/** An item of any thread, by id. */
export const itemOf = (s: ClientState, id: string): EntityOf<"item"> | undefined =>
  [...s.threadItems.values()].flat().find((i) => i.id === id);

/** Lets queued frames and timers run (the fake delivers each frame in a microtask). */
export const settle = (ms = 5) => new Promise<void>((r) => setTimeout(r, ms));
