// OpenRouter through Codex (M3.25): what each thread's params carry, where the key goes (the
// app-server's environment, never its argv, a frame, an event or an error), the state without a
// key, the payer checks, the model list, and the recorded turn. Against the fake app-server and a
// fake models API; nothing here reaches OpenRouter.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createFileRecorder,
  type DetectContext,
  isProviderError,
  readFixture,
  TurnReader,
  turnStreamProblems,
} from "@mythra/provider-kit";
import { afterAll, describe, expect, it } from "vitest";
import { threadParams } from "../config.ts";
import {
  FAKE_SERVER_PATH,
  FakeCodex,
  type FakeServerScript,
  fakeOpenOptions,
  turnFromFixture,
} from "../testing/fake-script.ts";
import {
  createOpenRouterAdapter,
  OPENROUTER_KEY_ENV,
  type OpenRouterAdapter,
  type OpenRouterAdapterOptions,
  type OpenRouterKey,
} from "./adapter.ts";
import { fetchCatalog, parseCatalog } from "./catalog.ts";

const fake = new FakeCodex();
const adapters: OpenRouterAdapter[] = [];
afterAll(async () => {
  await Promise.all(adapters.map((a) => a.dispose()));
  await fake.cleanup();
});

const API = "https://openrouter.test/api/v1";
const MODEL = "openai/gpt-5-mini";
const LIST = {
  data: [
    {
      id: MODEL,
      name: "OpenAI: GPT-5 Mini",
      context_length: 400000,
      architecture: { input_modalities: ["text", "image"] },
      pricing: { prompt: "0.00000025", completion: "0.000002", input_cache_read: "0.000000025" },
      supported_parameters: ["tools", "reasoning"],
    },
  ],
};

/** A fake models API that answers `answer` and notes each call's URL and authorization. */
function modelsApi(
  answer: (url: string) => Response | Promise<Response> = () => Response.json(LIST),
) {
  const calls: { url: string; authorization: string | null }[] = [];
  const f = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return answer(String(url));
  };
  return { calls, fetch: f as typeof fetch };
}

let n = 0;
function openRouter(
  script: FakeServerScript,
  key: () => Promise<OpenRouterKey>,
  api = modelsApi(),
  extra: Partial<OpenRouterAdapterOptions> = {},
): OpenRouterAdapter {
  const path = fake.path(`openrouter-${++n}.json`);
  writeFileSync(path, JSON.stringify(script));
  const a = createOpenRouterAdapter({
    command: {
      path: process.execPath,
      args: ["--disable-warning=ExperimentalWarning", FAKE_SERVER_PATH, path],
    },
    serverFolder: fake.path("server"),
    supervisorOptions: { idleMs: 0, closeGraceMs: 500, restartGraceMs: 20 },
    key,
    apiBase: API,
    fetch: api.fetch,
    ...extra,
  });
  adapters.push(a);
  return a;
}

/** The script with a log of every method the fake receives, and a probe of its argv and key. */
function logged(script: FakeServerScript) {
  const logPath = fake.path(`log-${++n}.txt`);
  const probePath = fake.path(`probe-${n}.json`);
  const lines = () => (existsSync(logPath) ? readFileSync(logPath, "utf8").trim().split("\n") : []);
  return {
    script: { ...script, logPath, probePath, probeEnv: [OPENROUTER_KEY_ENV] },
    lines,
    methods: () => lines().map((l) => l.split(" ")[0] ?? ""),
    params: (m: string) =>
      JSON.parse(
        lines()
          .find((l) => l.startsWith(`${m} `))
          ?.slice(m.length + 1) ?? "null",
      ),
    probe: () =>
      existsSync(probePath)
        ? (JSON.parse(readFileSync(probePath, "utf8")) as {
            argv: string[];
            env: Record<string, string | null>;
          })
        : null,
  };
}

const ctx = (): DetectContext => ({
  env: process.env,
  platform: process.platform,
  homeDir: "",
  launcher: fakeOpenOptions().launcher,
});

describe("openrouter", () => {
  // quirk: OPENROUTER-001, OPENROUTER-002, OPENROUTER-005, CODEX-005, CODEX-006
  it("routes each thread to OpenRouter in its own params, with the key only in Codex's environment", async () => {
    const key = `sk-or-v1-${randomUUID()}`;
    const log = logged({ turns: [{ id: "u1", steps: [{ complete: "completed" }] }] });
    const a = openRouter(log.script, async () => ({ key }));
    const detected = await a.detect(ctx());
    expect(detected).toMatchObject({ status: "ready", auth: { billing: "apiKey" } });
    const recording = fake.path(`frames-${n}.jsonl`);
    const s = await a.open(
      fakeOpenOptions({
        model: MODEL,
        recorder: createFileRecorder({ path: recording, provider: "openrouter" }),
      }),
    );
    const events = await new TurnReader(s.send({ text: "hi" })).finish(5_000);
    await s.close();

    expect(log.params("thread/start")).toMatchObject({
      modelProvider: "mythra-openrouter",
      config: {
        model_providers: {
          "mythra-openrouter": {
            base_url: API,
            env_key: OPENROUTER_KEY_ENV,
            wire_api: "responses",
          },
        },
        features: {
          apps: false,
          remote_plugin: false,
          goals: false,
          image_generation: false,
          multi_agent_v2: false,
        },
        agents: { enabled: false },
        apps: { _default: { enabled: false } },
        web_search: "disabled",
        // The agent's commands see the variable blank.
        shell_environment_policy: { set: { [OPENROUTER_KEY_ENV]: "" } },
        model_context_window: 400000,
      },
    });
    const probe = log.probe();
    expect(probe?.env[OPENROUTER_KEY_ENV]).toBe(key);
    const elsewhere = [
      JSON.stringify(probe?.argv),
      log.lines().join("\n"),
      readFileSync(recording, "utf8"),
      JSON.stringify(events),
      JSON.stringify(s.init),
      JSON.stringify(detected),
    ];
    for (const text of elsewhere) expect(text).not.toContain(key);

    // A route can't turn Codex's own delegation back on.
    const routed = threadParams(fakeOpenOptions(), {
      modelProvider: "x",
      config: { features: { multi_agent_v2: true }, agents: { enabled: true } },
    });
    expect(routed.config).toMatchObject({
      features: { multi_agent_v2: false },
      agents: { enabled: false },
    });
  });

  // quirk: CODEX-071, CODEX-072
  it("asks about the user's own tools at Ask first, and goes without the ChatGPT account's", async () => {
    const mcp_servers = { notes: { command: "notes" } };
    const log = logged({ turns: [], replies: { "config/read": [{ config: { mcp_servers } }] } });
    const a = openRouter(log.script, async () => ({ key: `sk-or-v1-${randomUUID()}` }));
    await (await a.open(fakeOpenOptions({ model: MODEL, permissionMode: "ask" }))).close();
    expect(log.params("thread/start").config).toMatchObject({
      features: { apps: false, remote_plugin: false },
      mcp_servers: { notes: { default_tools_approval_mode: "prompt" } },
      plugins: { _default: { enabled: false } },
      apps: { _default: { enabled: false, default_tools_approval_mode: "prompt" } },
    });
    expect(log.methods()).not.toContain("plugin/installed");
  });

  it("needs setting up without a key: nothing is fetched or started, and sessions are refused", async () => {
    const api = modelsApi();
    const log = logged({ turns: [] });
    const note = "Dictation can use this key too.";
    const a = openRouter(log.script, async () => ({ key: null, note }), api);
    const d = await a.detect(ctx());
    expect(d).toMatchObject({
      status: "needsSetup",
      auth: { billing: "apiKey", fingerprint: "" },
      apiKey: { label: "OpenRouter API key", saved: false, note },
    });
    expect(d.error).toBeUndefined();
    expect(await a.models(ctx())).toEqual([]);
    const err = await a.open(fakeOpenOptions()).catch((e: unknown) => e);
    expect(isProviderError(err, "signedOut")).toBe(true);
    expect(api.calls).toEqual([]);
    expect(log.probe()).toBeNull();

    // A keychain that can't be read is a fault, not a missing key.
    const locked = openRouter(log.script, async () => {
      throw new Error("The keychain is locked.");
    });
    expect(await locked.detect(ctx())).toMatchObject({
      status: "error",
      error: "The keychain is locked.",
    });
  });

  // quirk: OPENROUTER-005
  it("refuses a turn before Codex sees it when the key changed or went, or the thread isn't routed", async () => {
    let key: string | null = "sk-or-v1-first";
    const log = logged({ turns: [] });
    const a = openRouter(log.script, async () => ({ key }));
    const s = await a.open(fakeOpenOptions());
    for (const next of ["sk-or-v1-second", null]) {
      key = next;
      const end = (await new TurnReader(s.send({ text: "hi" })).finish(5_000)).at(-1);
      expect(end).toMatchObject({
        type: "turn.ended",
        status: "failed",
        notAccepted: true,
        error: { kind: "auth" },
      });
    }
    await s.close();
    expect(log.methods()).not.toContain("turn/start");

    key = "sk-or-v1-first";
    const other = logged({ turns: [], startProvider: "openai" });
    const err = await openRouter(other.script, async () => ({ key }))
      .open(fakeOpenOptions())
      .catch((e: unknown) => e);
    expect(isProviderError(err, "billingAmbiguous")).toBe(true);
    expect(other.methods()).not.toContain("turn/start");
  });

  // quirk: OPENROUTER-006, OPENROUTER-007
  it("lists the models that take tools with their prices, and keeps the list for a start offline", async () => {
    const models = parseCatalog({
      data: [
        {
          id: "a/m",
          name: "A",
          context_length: 200000,
          architecture: { input_modalities: ["text", "image"] },
          pricing: { prompt: "0.000003", completion: "0.000015", input_cache_read: "0.0000003" },
          supported_parameters: ["tools", "reasoning"],
        },
        { id: "b/no-tools", pricing: { prompt: "0", completion: "0" }, supported_parameters: [] },
        {
          id: "c/variable",
          pricing: { prompt: "-1", completion: "-1" },
          supported_parameters: ["tools"],
        },
        { id: "a/m", supported_parameters: ["tools"] },
      ],
    });
    expect(models).toEqual([
      {
        id: "a/m",
        label: "A",
        contextWindow: 200000,
        images: true,
        reasoning: true,
        price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3 },
      },
      { id: "c/variable", label: "c/variable", images: false, reasoning: false, price: null },
    ]);

    // The key's own list first; if it fails for any reason but a refused key, the public list,
    // fetched without the key. A refused key stops there, and no error carries the key on.
    const key = "sk-or-v1-list";
    const deps = (api: ReturnType<typeof modelsApi>) => ({
      fetch: api.fetch,
      baseUrl: API,
      timeoutMs: 5_000,
    });
    const busy = modelsApi((url) =>
      url.endsWith("/models/user") ? new Response("busy", { status: 503 }) : Response.json(LIST),
    );
    expect((await fetchCatalog(deps(busy), key, new Date(0))).source).toBe("public");
    expect(busy.calls).toEqual([
      { url: `${API}/models/user`, authorization: `Bearer ${key}` },
      { url: `${API}/models?supported_parameters=tools`, authorization: null },
    ]);
    const refused = modelsApi(() => new Response("no", { status: 401 }));
    await expect(fetchCatalog(deps(refused), key, new Date(0))).rejects.toMatchObject({
      kind: "auth",
    });
    expect(refused.calls).toHaveLength(1);
    const echo = modelsApi(() => Promise.reject(new Error(`refused for Bearer ${key}`)));
    const err = (await fetchCatalog(deps(echo), key, new Date(0)).catch(
      (e: unknown) => e,
    )) as Error;
    expect(err.message).toContain("refused for Bearer");
    expect(err.message).not.toContain(key);

    // Detection keeps the list in a file; a start that can't reach OpenRouter still has it.
    const cacheFile = fake.path("models.json");
    const online = openRouter({ turns: [] }, async () => ({ key }), modelsApi(), { cacheFile });
    expect((await online.detect(ctx())).status).toBe("ready");
    expect(readFileSync(cacheFile, "utf8")).not.toContain(key);
    const offline = modelsApi(() => Promise.reject(new Error("offline")));
    const later = openRouter({ turns: [] }, async () => ({ key }), offline, { cacheFile });
    expect((await later.detect(ctx())).status).toBe("ready");
    expect(await later.models(ctx())).toEqual([
      {
        id: MODEL,
        label: "OpenAI: GPT-5 Mini",
        efforts: ["low", "medium", "high"],
        contextWindow: 400000,
        pricingKey: MODEL,
      },
    ]);
    // A models API that never answers doesn't hold detection (every send at start-up waits for it).
    const stuck = modelsApi(() => new Promise<Response>(() => {}));
    const slow = openRouter({ turns: [] }, async () => ({ key }), stuck, {
      cacheFile,
      quickMs: 50,
    });
    expect((await slow.detect(ctx())).status).toBe("ready");
    // A refused key is the user's to fix, even with a list kept.
    const rejected = openRouter({ turns: [] }, async () => ({ key }), refused, { cacheFile });
    expect(await rejected.detect(ctx())).toMatchObject({
      status: "error",
      apiKey: { saved: true, rejected: true },
      error: expect.stringContaining("Replace it in Settings"),
    });
  });

  // quirk: OPENROUTER-001, OPENROUTER-004
  it("plays the recorded turn: the command ran with the key blank, and the metadata warning is a diagnostic", async () => {
    const path = fileURLToPath(
      new URL("../../fixtures/openrouter/loopback.jsonl", import.meta.url),
    );
    const { threadId, turn } = turnFromFixture(readFixture(path));
    const a = openRouter({ threadId, turns: [turn] }, async () => ({ key: "sk-or-v1-replay" }));
    const s = await a.open(fakeOpenOptions({ model: MODEL }));
    const events = await new TurnReader(s.send({ text: "Run it, then say done." })).finish(5_000);
    await s.close();
    expect(turnStreamProblems(events)).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: "turn.ended", status: "completed" });
    expect(JSON.stringify(events)).toContain("KEY=[]");
    expect(events.filter((e) => e.type === "diagnostic")).toEqual([
      expect.objectContaining({ message: expect.stringContaining("Model metadata") }),
    ]);
  });
});
