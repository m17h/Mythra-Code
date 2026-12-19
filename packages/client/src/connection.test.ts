// hello and versioning (protocol.md §2): N and N−1 connect; no common version and a refused ticket
// are final, with no reconnect loop.
import { afterEach, describe, expect, it } from "vitest";
import { connectToFake, settle, waitFor } from "../test-support/harness.ts";
import { FakeEngine } from "../test-support/index.ts";
import type { MythraClient } from "./client.ts";

let client: MythraClient | undefined;
afterEach(() => client?.close());

describe("hello", () => {
  it("connects when both sides speak the same version", async () => {
    const engine = new FakeEngine({ protocols: [1] });
    ({ client } = connectToFake(engine, { protocols: [1] }));
    const s = await waitFor(client, (s) => s.connection.phase === "ready");
    expect(s.connection.hello?.protocol).toBe(1);
  });

  it("settles on N−1 when the engine is one version behind the client", async () => {
    const engine = new FakeEngine({ protocols: [1] });
    ({ client } = connectToFake(engine, { protocols: [2, 1] }));
    const s = await waitFor(client, (s) => s.connection.phase === "ready");
    expect(s.connection.hello?.protocol).toBe(1);
  });

  it("picks the newest common version when the engine speaks N−1 and N", async () => {
    const engine = new FakeEngine({ protocols: [1, 2] });
    ({ client } = connectToFake(engine, { protocols: [2, 1] }));
    const s = await waitFor(client, (s) => s.connection.phase === "ready");
    expect(s.connection.hello?.protocol).toBe(2);
  });

  it("stops at versionMismatch with no common version, and fails waiting calls", async () => {
    const engine = new FakeEngine({ protocols: [3, 4] });
    ({ client } = connectToFake(engine, { protocols: [1] }));
    const pending = client.call("voice.status", {});
    const s = await waitFor(client, (s) => s.connection.phase === "versionMismatch");
    expect(s.connection.engineProtocols).toEqual([3, 4]);
    await expect(pending).rejects.toMatchObject({ code: "CLIENT_CLOSED" });
    await settle(20);
    expect(engine.connectionCount).toBe(1);
  });

  it("stops at unauthorized when the ticket is refused, and reconnect() tries again", async () => {
    const engine = new FakeEngine();
    let good = false;
    ({ client } = connectToFake(engine, {
      auth: () => ({ kind: "ticket", ticket: good ? engine.issueTicket() : "tkt_bogus" }),
    }));
    await waitFor(client, (s) => s.connection.phase === "unauthorized");
    await settle(20);
    expect(engine.connectionCount).toBe(1);
    good = true;
    client.reconnect();
    await waitFor(client, (s) => s.connection.phase === "ready");
  });
});
