// The heartbeat must never drop a healthy idle client. It once did: a client that only answered
// pings sat right at the "quiet for two intervals" limit, and timer drift pushed it over. Fake
// timers make the jitter deterministic: every other tick runs 10 ms late.
import { duplexPair } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WsSocket } from "./socket.ts";

const EVERY = 1_000;
const PING = 0x89; // FIN + ping
// FIN + pong, masked (client frames must be), empty payload, mask key 1 2 3 4.
const PONG = Buffer.from([0x8a, 0x80, 1, 2, 3, 4]);

afterEach(() => vi.useRealTimers());

async function openAfterTicks(ticks: number, answersPings: boolean): Promise<boolean> {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  const [server, client] = duplexPair();
  let closed = false;
  const ws = new WsSocket(
    server,
    Buffer.alloc(0),
    { maxMessageBytes: 1024, heartbeatMs: EVERY },
    { text: () => {}, closed: () => (closed = true), drain: () => {} },
  );
  client.on("data", (b: Buffer) => {
    if (answersPings && b[0] === PING) client.write(PONG);
  });
  client.on("error", () => {});
  for (let i = 0; i < ticks; i++) {
    const late = i % 2 === 1 ? 10 : 0;
    vi.setSystemTime(Date.now() + late); // this tick fires late
    await vi.advanceTimersByTimeAsync(EVERY);
    vi.setSystemTime(Date.now() - late);
    await new Promise((r) => setImmediate(r)); // let the pong arrive
  }
  const open = ws.open && !closed;
  ws.terminate();
  client.destroy();
  return open;
}

describe("WebSocket heartbeat", () => {
  it("keeps a quiet client that answers pings, despite timer jitter", async () => {
    expect(await openAfterTicks(12, true)).toBe(true);
  });

  it("drops a client that stops answering", async () => {
    expect(await openAfterTicks(4, false)).toBe(false);
  });
});
