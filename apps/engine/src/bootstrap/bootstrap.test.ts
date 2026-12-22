import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HealthResponse, TicketResponse } from "@mythra/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { readEngineJson, writeEngineJson } from "./engine-json.ts";
import { askOwner } from "./lock.ts";
import { enginePaths } from "./paths.ts";
import { createShutdown, type Shutdown } from "./shutdown.ts";
import { type StartResult, startEngine } from "./start.ts";
import { createTicketStore } from "./tickets.ts";

const homes: string[] = [];
const shutdowns: Shutdown[] = [];
afterEach(async () => {
  for (const s of shutdowns.splice(0)) await s.shutdown("test over");
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

function start(home: string) {
  const shutdown = createShutdown({ exit: () => {} });
  shutdowns.push(shutdown);
  return startEngine({
    paths: enginePaths(home),
    version: "9.9.9-test",
    dev: false,
    secureDir: async () => {},
    shutdown,
    log: () => {},
  }).then((result) => ({ result, shutdown }));
}

function newHome(): string {
  const home = mkdtempSync(join(tmpdir(), "mythra-engine-test-"));
  homes.push(home);
  return home;
}

function call(port: number, method: string, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: unknown }>((done, fail) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => {
        text += d;
      });
      res.on("end", () =>
        done({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null }),
      );
    });
    req.on("error", fail);
    req.end(method === "POST" ? "{}" : undefined);
  });
}

const ready = (r: StartResult) => {
  if (r.kind !== "ready") throw new Error("expected a ready engine");
  return r.engine;
};

describe("tickets", () => {
  it("are good once, and not after 60 s", () => {
    let now = 1_000;
    const store = createTicketStore({ now: () => now });
    const a = store.issue();
    expect(store.redeem(a.ticket)).toBe(true);
    expect(store.redeem(a.ticket)).toBe(false);
    const b = store.issue();
    now += 60_000;
    expect(store.redeem(b.ticket)).toBe(false);
    expect(store.redeem("made-up")).toBe(false);
  });
});

describe("engine start-up", () => {
  it("gives one engine when two start at once, and publishes a matching engine.json", async () => {
    const home = newHome();
    const [a, b] = await Promise.all([start(home), start(home)]);
    const results = [a.result, b.result];
    expect(results.filter((r) => r.kind === "ready")).toHaveLength(1);
    expect(results.find((r) => r.kind === "locked")).toEqual({
      kind: "locked",
      ownerPid: process.pid,
    });

    const engine = ready(results.find((r) => r.kind === "ready") as StartResult);
    const file = readEngineJson(enginePaths(home).engineJson);
    expect(file).toEqual(engine.info);

    const health = await call(engine.info.port, "GET", "/health");
    expect(health.status).toBe(200);
    const parsed = HealthResponse.parse(health.body);
    expect(parsed).toMatchObject({
      pid: process.pid,
      instanceId: file?.instanceId,
      state: "ready",
    });
  });

  it("issues tickets only for the bootstrap secret, and enforces Host and Origin", async () => {
    const { result } = await start(newHome());
    const { info } = ready(result);
    const auth = { authorization: `Bearer ${info.bootstrapSecret}` };

    expect((await call(info.port, "POST", "/auth/ticket")).status).toBe(401);
    expect(
      (await call(info.port, "POST", "/auth/ticket", { authorization: "Bearer x" })).status,
    ).toBe(401);
    const ok = await call(info.port, "POST", "/auth/ticket", auth);
    expect(ok.status).toBe(200);
    TicketResponse.parse(ok.body);

    // DNS rebinding and cross-site pages: wrong Host → 421, foreign Origin → 403.
    expect((await call(info.port, "GET", "/health", { host: "evil.example" })).status).toBe(421);
    expect(
      (await call(info.port, "GET", "/health", { host: "localhost.evil.example" })).status,
    ).toBe(421);
    const origin = { origin: "https://evil.example" };
    expect((await call(info.port, "POST", "/auth/ticket", { ...auth, ...origin })).status).toBe(
      403,
    );
    expect((await call(info.port, "GET", "/health", { origin: "tauri://localhost" })).status).toBe(
      200,
    );
    // The Vite origin is for dev builds only.
    expect(
      (await call(info.port, "GET", "/health", { origin: "http://localhost:5173" })).status,
    ).toBe(403);
  });

  it("re-publishes a deleted engine.json when another start knocks, and cleans up on shutdown", async () => {
    const home = newHome();
    const paths = enginePaths(home);
    const first = await start(home);
    const { info } = ready(first.result);

    rmSync(paths.engineJson);
    // What a losing engine does: connect to the lock and learn the owner.
    expect(await askOwner(paths.lockAddress)).toEqual({ alive: true, pid: process.pid });
    expect(readEngineJson(paths.engineJson)?.instanceId).toBe(info.instanceId);

    await first.shutdown.shutdown("test");
    expect(existsSync(paths.engineJson)).toBe(false);
    // The lock is free again: the next start wins it.
    const second = await start(home);
    expect(second.result.kind).toBe("ready");
  });

  // quirk: PLATFORM-029
  it("replaces engine.json while another process keeps reading it", async () => {
    const home = newHome();
    const file = enginePaths(home).engineJson;
    writeFileSync(file, "{}");
    // A poller like the shell's or a client's, only much busier: about half of plain renames fail,
    // so ten writes without the retry can't all pass.
    const reader = spawn(
      process.execPath,
      [
        "-e",
        `const fs=require("fs");console.log("go");setInterval(()=>{for(let i=0;i<20;i++){try{fs.readFileSync(${JSON.stringify(file)})}catch{}}},1);setTimeout(()=>process.exit(0),10000);`,
      ],
      { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    );
    try {
      await new Promise((r) => reader.stdout.once("data", r));
      const info = {
        pid: process.pid,
        processStartedAt: new Date().toISOString(),
        exePath: process.execPath,
        port: 1,
        version: "9.9.9-test",
        protocols: [1],
        instanceId: "",
        bootstrapSecret: "s".repeat(43),
      };
      for (let n = 0; n < 10; n++) writeEngineJson(file, { ...info, instanceId: `i${n}` });
      expect(readEngineJson(file)?.instanceId).toBe("i9");
    } finally {
      reader.kill();
    }
  });
});
