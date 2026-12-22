// The WebSocket server end to end: the real client against the composed engine (fake provider).
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import type { Duplex } from "node:stream";
import type { MythraClient, SocketFactory, SocketLike } from "@mythra/client";
import type { Item, Turn, VersionAdapter } from "@mythra/protocol";
import { turn } from "@mythra/provider-kit";
import { afterEach, describe, expect, it } from "vitest";
import {
  BINDING,
  ok,
  removeHome,
  startTestEngine,
  type TestEngine,
  threadOf,
  until,
} from "../test-support.ts";
import { FrameParser, frameHeader, OP } from "./frames.ts";

const engines: TestEngine[] = [];
const clients: MythraClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const e of engines.splice(0)) {
    await e.stop();
    removeHome(e.home);
  }
});

async function start(o: Parameters<typeof startTestEngine>[0]) {
  const e = await startTestEngine(o);
  engines.push(e);
  return e;
}

function client(e: TestEngine, o: Parameters<TestEngine["client"]>[0] = {}) {
  const c = e.client(o);
  clients.push(c);
  return c;
}

const phase = (c: MythraClient) => c.store.getSnapshot().connection.phase;
const ready = (c: MythraClient) => until(() => phase(c) === "ready");

/** A WebSocket upgrade by hand, since the platform WebSocket can't set Host or Origin. */
function rawUpgrade(port: number, headers: Record<string, string>): Promise<number> {
  return new Promise((done, fail) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path: "/ws",
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": randomBytes(16).toString("base64"),
        ...headers,
      },
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      done(res.statusCode ?? 0);
    });
    req.on("response", (res) => {
      res.resume();
      done(res.statusCode ?? 0);
    });
    req.on("error", fail);
    req.end();
  });
}

/** The platform WebSocket, with every text frame the engine sent kept in `frames`. */
function recordingSocket(frames: string[]): SocketFactory {
  return (url) => {
    const ws = new WebSocket(url);
    const like: SocketLike = {
      get readyState() {
        return ws.readyState;
      },
      send: (d) => ws.send(d),
      close: (code, reason) => ws.close(code, reason),
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    ws.onopen = (ev) => like.onopen?.(ev);
    ws.onmessage = (ev) => {
      frames.push(String(ev.data));
      like.onmessage?.(ev);
    };
    ws.onclose = (ev) => like.onclose?.(ev);
    ws.onerror = (ev) => like.onerror?.(ev);
    return like;
  };
}

const assistantText = (c: MythraClient) =>
  [...c.store.getSnapshot().threadItems.values()]
    .flat()
    .filter((i): i is Extract<Item, { type: "assistant" }> => i.type === "assistant")
    .map((i) => i.text)
    .join("");

describe("WebSocket server", () => {
  it("runs a fake turn end to end through the real client", async () => {
    const e = await start({
      script: { turns: [turn().text("Hello over the wire", { chunk: 4 }).end()] },
    });
    const c = client(e);
    await ready(c);
    expect(c.store.getSnapshot().connection.hello).toMatchObject({ protocol: 1 });

    const { projectId } = (await c.call("project.add", { path: e.projectDir })).result;
    const created = await c.call("thread.create", {
      projectId,
      binding: BINDING,
      checkout: { kind: "projectFolder" },
    } as never);
    const { threadId } = (created as { result: { threadId: string } }).result;
    const sub = c.subscribe("thread", { threadId: String(threadId) });
    await until(() => c.store.getSnapshot().topics.get(sub.key)?.phase === "live");
    await c.call("turn.send", { threadId, input: { text: "hi" } } as never);

    await until(() =>
      [...c.store.getSnapshot().entities.turn.values()].some(
        (t) => (t as Turn).status === "completed",
      ),
    );
    await until(() => assistantText(c) === "Hello over the wire");
    expect(e.composed.ws.clients()).toBe(1);
    sub.unsubscribe();
  });

  it("tells an open providers subscription about a provider detected after start-up", async () => {
    const e = await start({ script: { turns: [] }, detectDelayMs: 400, detectWaitMs: 0 });
    const c = client(e);
    await ready(c);
    const sub = c.subscribe("providers");
    await until(() => c.store.getSnapshot().topics.get(sub.key)?.phase === "live");
    expect(c.store.getSnapshot().entities.provider.size).toBe(0);
    await until(() => c.store.getSnapshot().entities.provider.get("codex")?.status === "ready");
    sub.unsubscribe();
  });

  it("refuses a ticket the second time", async () => {
    const e = await start({ script: { turns: [] } });
    const ticket = await e.ticket();
    const first = client(e, { auth: () => ({ kind: "ticket", ticket }) });
    await ready(first);
    const second = client(e, { auth: () => ({ kind: "ticket", ticket }) });
    await until(() => phase(second) === "unauthorized");
    expect(phase(first)).toBe("ready");
  });

  it("refuses an upgrade with a foreign Host (421) or Origin (403)", async () => {
    const e = await start({ script: { turns: [] } });
    expect(await rawUpgrade(e.port, { host: `evil.example:${e.port}` })).toBe(421);
    expect(await rawUpgrade(e.port, { origin: "https://evil.example" })).toBe(403);
    expect(await rawUpgrade(e.port, { origin: "tauri://localhost" })).toBe(101);
  });

  it("accepts a client one version behind and refuses one two behind", async () => {
    const identity: VersionAdapter = {
      upgradeParams: (_m, p) => p,
      downgradeResult: (_m, r) => r,
      downgradeNotification: (_m, p) => p,
    };
    // This build speaks only 1, so pretend the engine is at 3.
    const e = await start({
      script: { turns: [] },
      ws: { versions: { supported: [3, 2], adapterFor: () => identity } },
    });
    const behind = client(e, { protocols: [2] });
    await ready(behind);
    expect(behind.store.getSnapshot().connection.hello).toMatchObject({ protocol: 2 });
    const tooOld = client(e, { protocols: [1] });
    await until(() => phase(tooOld) === "versionMismatch");
    expect(tooOld.store.getSnapshot().connection.engineProtocols).toEqual([3, 2]);
  });

  it("drops a stalled subscriber's backlog for one resnapshot, keeping its buffer small", async () => {
    let raw: Duplex | null = null;
    const e = await start({
      script: { turns: [turn().text("x".repeat(20_000), { chunk: 200 }).end()] },
      maxPendingBytes: 8 * 1024,
      ws: { limits: { lowWaterBytes: 1 }, onSocket: (s) => (raw = s) },
    });
    const frames: string[] = [];
    const c = client(e, { createSocket: recordingSocket(frames) });
    await ready(c);
    const { projectId } = await ok(e, "project.add", { path: e.projectDir });
    const { threadId } = await ok(e, "thread.create", {
      projectId,
      binding: BINDING,
      checkout: { kind: "projectFolder" },
    });
    const sub = c.subscribe("thread", { threadId: String(threadId) });
    await until(() => c.store.getSnapshot().topics.get(sub.key)?.phase === "live");

    // The client stops reading: nothing the engine writes leaves the socket.
    const socket = raw as unknown as Duplex & { writableLength: number };
    socket.cork();
    const rev = (await threadOf(e, threadId as string)).thread.rev;
    await ok(e, "turn.send", { threadId, input: { text: "go" } }, rev);
    await until(
      async () => (await threadOf(e, threadId as string)).turns[0]?.status === "completed",
    );
    // About a hundred deltas went by; the socket holds at most one of them.
    expect(socket.writableLength).toBeLessThan(16 * 1024);

    socket.uncork();
    await until(() => assistantText(c).length === 20_000);
    const methods = frames.map((f) => (JSON.parse(f) as { method?: string }).method);
    expect(methods).toContain("sub.resnapshot");
    const resnap = frames.find((f) => f.includes('"sub.resnapshot"')) as string;
    expect(JSON.parse(resnap).params.reason).toBe("overflow");
  });
});

/** A client frame: masked unless told otherwise. */
function clientFrame(op: number, payload: Buffer, o: { fin?: boolean; mask?: boolean } = {}) {
  const head = frameHeader(op, payload.length);
  head[0] = (o.fin === false ? 0 : 0x80) | op;
  if (o.mask === false) return Buffer.concat([head, payload]);
  head[1] = (head[1] as number) | 0x80;
  const key = randomBytes(4);
  const masked = payload.map((b, i) => b ^ (key[i % 4] as number));
  return Buffer.concat([head, key, masked]);
}

describe("frame parser", () => {
  it("reassembles a fragmented 64-bit-length message fed in odd slices", () => {
    const text = "é".repeat(40_000); // 80 000 bytes, split inside a character
    const bytes = Buffer.from(text, "utf8");
    const wire = Buffer.concat([
      clientFrame(OP.text, bytes.subarray(0, 70_001), { fin: false }),
      clientFrame(OP.ping, Buffer.from("hi")),
      clientFrame(OP.continuation, bytes.subarray(70_001)),
    ]);
    const parser = new FrameParser(1 << 20);
    const events = [];
    for (let i = 0; i < wire.length; i += 997)
      events.push(...parser.push(wire.subarray(i, i + 997)));
    expect(events.map((e) => e.kind)).toEqual(["ping", "text"]);
    expect(events[1]).toEqual({ kind: "text", text });
  });

  it("refuses an oversized message from its header, unmasked frames and bad UTF-8", () => {
    const big = clientFrame(OP.text, Buffer.alloc(5_000, 0x61)).subarray(0, 8);
    expect(new FrameParser(4_096).push(big)).toMatchObject([{ kind: "fail", code: 1009 }]);
    const plain = clientFrame(OP.text, Buffer.from("{}"), { mask: false });
    expect(new FrameParser(4_096).push(plain)).toMatchObject([{ kind: "fail", code: 1002 }]);
    const bad = clientFrame(OP.text, Buffer.from([0x7b, 0xc3, 0x28, 0x7d]));
    expect(new FrameParser(4_096).push(bad)).toMatchObject([{ kind: "fail", code: 1007 }]);
  });
});
