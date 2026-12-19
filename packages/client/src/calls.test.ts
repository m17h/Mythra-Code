// Commands (protocol.md §4.1): a command re-sent after a lost response keeps its cmd.id and gets
// the stored receipt; a required expectRev comes from the store, and is never guessed.
import { afterEach, describe, expect, it } from "vitest";
import { connectToFake, waitFor } from "../test-support/harness.ts";
import { FakeEngine, makeRequest, makeThread } from "../test-support/index.ts";
import type { MythraClient } from "./client.ts";

const T = "thr_T1";
const R = "req_R1";

let client: MythraClient | undefined;
afterEach(() => client?.close());

function engineWithRequest() {
  const engine = new FakeEngine();
  engine.put("thread", makeThread({ id: T }));
  engine.put("request", makeRequest({ id: R, threadId: T, rev: 3 }));
  engine.handle("request.answer", (args, ctx) => {
    ctx.update("request", String(args.requestId), { state: "claimed" });
    return { state: "claimed" };
  });
  return engine;
}

describe("commands", () => {
  it("re-sends with the same UUID after a lost response and takes the receipt as the result", async () => {
    const engine = engineWithRequest();
    ({ client } = connectToFake(engine));
    client.subscribe("thread", { threadId: T });
    await waitFor(client, (s) => s.entities.request.has(R));

    engine.loseNextResponse("request.answer");
    const res = await client.call("request.answer", {
      requestId: R,
      answer: { kind: "approval", optionId: "allow" },
    });

    const sent = engine.requests.filter((r) => r.method === "request.answer");
    expect(sent).toHaveLength(2);
    expect(sent[0]?.params).toEqual(sent[1]?.params);
    expect(sent[0]?.params.cmd).toMatchObject({ expectRev: 3 });
    expect(engine.executed).toEqual([{ method: "request.answer", commandId: res.commandId }]);
    expect(res).toMatchObject({ duplicate: true, result: { state: "claimed" } });
    expect(res.revs).toEqual({ [`request:${R}`]: 4 });
  });

  it("fails locally, without sending, when a required expectRev isn't known", async () => {
    const engine = engineWithRequest();
    ({ client } = connectToFake(engine));
    await waitFor(client, (s) => s.connection.phase === "ready");
    await expect(
      client.call("request.answer", {
        requestId: R,
        answer: { kind: "approval", optionId: "allow" },
      }),
    ).rejects.toMatchObject({ code: "EXPECT_REV_UNKNOWN" });
    expect(engine.requests.some((r) => r.method === "request.answer")).toBe(false);
  });
});
