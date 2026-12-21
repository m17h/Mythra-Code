// A key OpenRouter refuses, and the credits left on one (M3.34, OPENROUTER-009), against a local
// stand-in for OpenRouter's API on a loopback port: the real fetch, the real adapter, and the fake
// app-server for the Codex it runs on. Nothing here reaches OpenRouter.
import { writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { DetectContext } from "@mythra/provider-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FAKE_SERVER_PATH, FakeCodex, fakeOpenOptions } from "../testing/fake-script.ts";
import { createOpenRouterAdapter, type OpenRouterAdapter } from "./adapter.ts";
import { writeCachedCatalog } from "./catalog.ts";

const KEY = "sk-or-v1-stand-in-0123456789abcdef";
const LIST = {
  data: [{ id: "openai/gpt-5-mini", name: "GPT-5 Mini", supported_parameters: ["tools"] }],
};

/** What each path answers: a status and a body, or `hang` (never answers). */
type Answer = { status: number; body?: unknown } | "hang";
const answers: Record<string, Answer> = {};
const seen: { path: string; bearer: boolean }[] = [];

const server: Server = createServer((req, res) => {
  const path = (req.url ?? "").split("?")[0] ?? "";
  // Whether the key came as the bearer token; the header's value is never kept.
  seen.push({ path, bearer: req.headers.authorization === `Bearer ${KEY}` });
  const a = answers[path] ?? { status: 404 };
  if (a === "hang") return;
  res.writeHead(a.status, { "content-type": "application/json" });
  res.end(JSON.stringify(a.body ?? { error: { code: a.status, message: "No" } }));
});
let api = "";
const fake = new FakeCodex();
const adapters: OpenRouterAdapter[] = [];
beforeAll(async () => {
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});
afterAll(async () => {
  await Promise.all(adapters.map((a) => a.dispose()));
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  await fake.cleanup();
});

function serve(next: Record<string, Answer>) {
  for (const k of Object.keys(answers)) delete answers[k];
  Object.assign(answers, next);
  seen.length = 0;
}

let n = 0;
function adapter(key: string | null, extra: { cacheFile?: string; quickMs?: number } = {}) {
  const script = fake.path(`key-${++n}.json`);
  writeFileSync(script, JSON.stringify({ turns: [] }));
  const a = createOpenRouterAdapter({
    command: {
      path: process.execPath,
      args: ["--disable-warning=ExperimentalWarning", FAKE_SERVER_PATH, script],
    },
    serverFolder: fake.path("server"),
    key: async () => ({ key }),
    apiBase: api,
    ...extra,
  });
  adapters.push(a);
  return a;
}

const ctx = (): DetectContext => ({
  env: process.env,
  platform: process.platform,
  homeDir: "",
  launcher: fakeOpenOptions().launcher,
});

describe("OpenRouter's key and credits (OPENROUTER-009)", () => {
  it("shows a key OpenRouter refuses as rejected, also while a kept model list answers", async () => {
    serve({ "/api/v1/key": { status: 401 }, "/api/v1/models/user": { status: 401 } });
    const found = await adapter(KEY).detect(ctx());
    // Before M3.34 this was a plain error, with no `rejected` for Settings and the picker to show.
    expect(found).toMatchObject({
      status: "error",
      apiKey: { label: "OpenRouter API key", saved: true, rejected: true },
    });
    expect(found.error).toBe(
      "OpenRouter didn't accept the saved key (HTTP 401). Replace it in Settings › Providers.",
    );
    expect(JSON.stringify(found)).not.toContain(KEY);
    // The key went as the bearer token, to the key's details among others, and in no URL.
    expect(seen.find((s) => s.path === "/api/v1/key")).toEqual({
      path: "/api/v1/key",
      bearer: true,
    });
    expect(seen.every((s) => s.bearer && !s.path.includes(KEY))).toBe(true);

    // With a list kept, a models API that never answers doesn't hide the refusal.
    const cacheFile = fake.path("kept.json");
    writeCachedCatalog(cacheFile, {
      fetchedAt: new Date(0).toISOString(),
      source: "user",
      models: [{ id: "a/m", label: "A", images: false, reasoning: false, price: null }],
    });
    serve({ "/api/v1/key": { status: 403 }, "/api/v1/models/user": "hang" });
    expect(await adapter(KEY, { cacheFile, quickMs: 500 }).detect(ctx())).toMatchObject({
      status: "error",
      apiKey: { rejected: true },
      error: expect.stringContaining("(HTTP 403)"),
    });

    // An accepted key is ready, and a key check that can't be made says nothing about the key.
    serve({
      "/api/v1/key": { status: 200, body: { data: {} } },
      "/api/v1/models/user": { status: 200, body: LIST },
    });
    const ready = await adapter(KEY).detect(ctx());
    expect(ready).toMatchObject({ status: "ready", apiKey: { saved: true } });
    expect(ready.apiKey?.rejected).toBeUndefined();
    serve({ "/api/v1/key": { status: 503 }, "/api/v1/models/user": { status: 200, body: LIST } });
    expect((await adapter(KEY).detect(ctx())).status).toBe("ready");
  });

  it("reads what's left: the lower of the key's limit and the account's balance, never a guess", async () => {
    const read = async (key: string | null = KEY) => {
      const source = adapter(key).credits;
      if (!source) throw new Error("OpenRouter reports no credits");
      return source.read(ctx());
    };
    const key = (data: Record<string, unknown>): Answer => ({ status: 200, body: { data } });
    const balance = (total: number, used: number): Answer => ({
      status: 200,
      body: { data: { total_credits: total, total_usage: used } },
    });
    const noLimit = key({ label: "k", limit: null, limit_remaining: null, usage: 3 });

    serve({ "/api/v1/key": noLimit, "/api/v1/credits": balance(20, 7.5) });
    expect(await read()).toEqual({ remainingUsd: 12.5, totalUsd: 20, bound: "account" });
    expect(seen.map((s) => [s.path, s.bearer]).sort()).toEqual([
      ["/api/v1/credits", true],
      ["/api/v1/key", true],
    ]);

    // A key limit under the balance bounds it; a balance under the limit does.
    const limited = key({ limit: 10, limit_remaining: 4.25, limit_reset: "monthly" });
    serve({ "/api/v1/key": limited, "/api/v1/credits": balance(20, 7.5) });
    expect(await read()).toEqual({
      remainingUsd: 4.25,
      totalUsd: 10,
      bound: "key",
      resets: "monthly",
    });
    serve({
      "/api/v1/key": key({ limit: 50, limit_remaining: 45 }),
      "/api/v1/credits": balance(20, 17),
    });
    expect(await read()).toEqual({ remainingUsd: 3, totalUsd: 20, bound: "account" });

    // An organization member's key can't read the balance (403): its own limit still tells.
    serve({
      "/api/v1/key": key({ limit: 10, limit_remaining: 6 }),
      "/api/v1/credits": { status: 403 },
    });
    expect(await read()).toEqual({ remainingUsd: 6, totalUsd: 10, bound: "key" });

    // No number that can be trusted: no limit and no balance, no answer about the key (a balance
    // alone could be more than its limit allows), or a refused key. The read fails; nothing is shown.
    serve({ "/api/v1/key": noLimit, "/api/v1/credits": { status: 403 } });
    await expect(read()).rejects.toThrow("didn't report the credits left");
    serve({ "/api/v1/key": { status: 502 }, "/api/v1/credits": balance(20, 7.5) });
    await expect(read()).rejects.toThrow("key details didn't load (HTTP 502)");
    serve({ "/api/v1/key": { status: 401 }, "/api/v1/credits": { status: 401 } });
    const refused = (await read().catch((e: unknown) => e)) as Error;
    expect(refused.message).toBe("OpenRouter didn't accept the key (HTTP 401)");

    // No key saved: nothing to read, and nothing asked.
    serve({});
    expect(await read(null)).toBeNull();
    expect(seen).toEqual([]);
  });
});
