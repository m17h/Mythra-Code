// Codex on the user's OpenAI API key (M3.32): what each thread's params carry, where the key goes
// (the app-server's environment, never its argv, a frame, an event or a report), the sign-in left as
// it was, the state without a key or with a refused one, the payer checks, a thread moving between
// the two, and the recorded turn. Against the fake app-server and a fake models API; nothing here
// reaches OpenAI.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BillingChoice } from "@mythra/protocol";
import {
  createFileRecorder,
  type DetectContext,
  isProviderError,
  type ProviderSession,
  readFixture,
  TurnReader,
  turnStreamProblems,
} from "@mythra/provider-kit";
import { afterAll, describe, expect, it } from "vitest";
import type { CodexAdapter } from "../adapter.ts";
import {
  FAKE_SERVER_PATH,
  FakeCodex,
  type FakeServerScript,
  fakeOpenOptions,
  turnFromFixture,
} from "../testing/fake-script.ts";
import { createCodexBillingAdapter, OPENAI_KEY_ENV, OPENAI_KEY_MODEL_PROVIDER } from "./adapter.ts";

const fake = new FakeCodex();
const adapters: CodexAdapter[] = [];
afterAll(async () => {
  await Promise.all(adapters.map((a) => a.dispose()));
  await fake.cleanup();
});

const API = "https://openai.test/v1";
const KEY = "sk-proj-mythra-test-0123456789";
const AMBIENT = "sk-proj-ambient-9876543210";
const DONE: FakeServerScript["turns"] = [{ id: "u1", steps: [{ complete: "completed" }] }];

/** A fake models API that answers `status` and notes each call's URL and authorization. */
function modelsApi(status = 200, ids = ["fake-codex"]) {
  const calls: { url: string; authorization: string | null }[] = [];
  const f = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return status === 200
      ? Response.json({ object: "list", data: ids.map((id) => ({ id, object: "model" })) })
      : new Response("no", { status });
  };
  return { calls, fetch: f as typeof fetch };
}

let n = 0;
/** The script with a log of every method the fake receives, and a probe of its argv and keys. */
function setup(
  script: FakeServerScript,
  key: string | null = KEY,
  api = modelsApi(),
): ReturnType<typeof logged> & { a: CodexAdapter; api: ReturnType<typeof modelsApi> } {
  const log = logged(script);
  const path = fake.path(`openai-${++n}.json`);
  writeFileSync(path, JSON.stringify(log.script));
  const a = createCodexBillingAdapter({
    command: {
      path: process.execPath,
      args: ["--disable-warning=ExperimentalWarning", FAKE_SERVER_PATH, path],
    },
    serverFolder: fake.path("server"),
    supervisorOptions: { idleMs: 0, closeGraceMs: 500, restartGraceMs: 20 },
    apiKey: async () => key,
    apiBase: API,
    fetch: api.fetch,
  });
  adapters.push(a);
  return { ...log, a, api };
}

function logged(script: FakeServerScript) {
  const logPath = fake.path(`log-${++n}.txt`);
  const probePath = fake.path(`probe-${n}.json`);
  const lines = () => (existsSync(logPath) ? readFileSync(logPath, "utf8").trim().split("\n") : []);
  return {
    script: { ...script, logPath, probePath, probeEnv: [OPENAI_KEY_ENV, "OPENAI_API_KEY"] },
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

const ctx = (billing: BillingChoice): DetectContext => ({
  env: { ...process.env, OPENAI_API_KEY: AMBIENT },
  platform: process.platform,
  homeDir: "",
  launcher: fakeOpenOptions().launcher,
  billing,
});
/** As if the engine's env had let an ambient key through: it must never be used. */
const opts = (billing: BillingChoice) => {
  const base = fakeOpenOptions();
  return { ...base, env: { ...base.env, OPENAI_API_KEY: AMBIENT }, billing };
};

async function turn(s: ProviderSession) {
  const events = await new TurnReader(s.send({ text: "hi" })).finish(5_000);
  await s.close();
  return events;
}

describe("Codex on the user's API key", () => {
  // quirk: CODEX-062, CODEX-063, CODEX-005, CODEX-031
  it("routes a thread on the key to Mythra's provider in its own params, the key only in Codex's environment", async () => {
    const t = setup({ turns: DONE });
    const detected = await t.a.detect(ctx("apiKey"));
    expect(detected).toMatchObject({
      status: "ready",
      auth: { billing: "apiKey", label: "API key" },
      billingOptions: { selected: "apiKey", signInLabel: "Your ChatGPT sign-in" },
      apiKey: { label: "OpenAI API key", saved: true },
    });
    const recording = fake.path(`frames-${n}.jsonl`);
    const recorder = createFileRecorder({ path: recording, provider: "codex" });
    const s = await t.a.open({ ...opts("apiKey"), recorder });
    const events = await turn(s);
    expect(events.at(-1)).toMatchObject({ type: "turn.ended", status: "completed" });

    expect(t.params("thread/start")).toMatchObject({
      modelProvider: OPENAI_KEY_MODEL_PROVIDER,
      config: {
        model_providers: {
          [OPENAI_KEY_MODEL_PROVIDER]: {
            base_url: API,
            env_key: OPENAI_KEY_ENV,
            wire_api: "responses",
          },
        },
        // ChatGPT-only services stay with the sign-in.
        features: { apps: false, remote_plugin: false, multi_agent_v2: false },
        apps: { _default: { enabled: false } },
        memories: { generate_memories: false },
        // The agent's commands see the variable blank.
        shell_environment_policy: { set: { [OPENAI_KEY_ENV]: "" } },
      },
    });
    const probe = t.probe();
    expect(probe?.env).toEqual({ [OPENAI_KEY_ENV]: KEY, OPENAI_API_KEY: null });
    expect(t.api.calls).toEqual([{ url: `${API}/models`, authorization: `Bearer ${KEY}` }]);
    const elsewhere = [
      JSON.stringify(probe?.argv),
      t.lines().join("\n"),
      readFileSync(recording, "utf8"),
      JSON.stringify(events),
      JSON.stringify(s.init),
      JSON.stringify(detected),
    ];
    for (const text of elsewhere) expect(text).not.toContain(KEY);
    expect(t.methods()).not.toContain("account/login/start");
  });

  it("leaves the sign-in as it was: no key in its process, no key checked, an ambient one unused", async () => {
    const t = setup({ turns: DONE });
    expect(await t.a.detect(ctx("subscription"))).toMatchObject({
      status: "ready",
      auth: { billing: "subscription" },
      billingOptions: { selected: "subscription" },
      apiKey: { saved: true },
    });
    const s = await t.a.open(opts("subscription"));
    expect(s.init.auth.billing).toBe("subscription");
    await turn(s);
    expect(t.params("thread/start").modelProvider).toBeUndefined();
    expect(t.probe()?.env).toEqual({ [OPENAI_KEY_ENV]: null, OPENAI_API_KEY: null });
    expect(t.api.calls).toEqual([]);
  });

  it("needs a key on API-key billing, and never falls back to the sign-in", async () => {
    const t = setup({ turns: DONE }, null);
    expect(await t.a.detect(ctx("apiKey"))).toMatchObject({
      status: "needsSetup",
      auth: { billing: "apiKey", fingerprint: "" },
      apiKey: { saved: false },
      billingOptions: { selected: "apiKey" },
    });
    const err = await t.a.open(opts("apiKey")).catch((e: unknown) => e);
    expect(isProviderError(err, "signedOut")).toBe(true);
    expect((err as Error).message).toMatch(/No OpenAI API key is saved/);
    // Nothing started and nothing was fetched.
    expect(t.probe()).toBeNull();
    expect(t.api.calls).toEqual([]);
  });

  it("shows a key OpenAI refuses as rejected, and lists only the models the key may use", async () => {
    const refused = setup({ turns: [] }, KEY, modelsApi(401));
    const d = await refused.a.detect(ctx("apiKey"));
    expect(d).toMatchObject({ status: "error", apiKey: { saved: true, rejected: true } });
    expect(d.error).toMatch(/didn't accept the saved key \(HTTP 401\)/);
    expect(JSON.stringify(d)).not.toContain(KEY);

    const models = {
      data: ["fake-codex", "chatgpt-only"].map((id) => ({ id, displayName: id, hidden: false })),
      nextCursor: null,
    };
    const t = setup({ turns: [], models });
    expect((await t.a.detect(ctx("apiKey"))).status).toBe("ready");
    expect((await t.a.models(ctx("apiKey"))).map((m) => m.id)).toEqual(["fake-codex"]);
    expect((await t.a.models(ctx("subscription"))).map((m) => m.id)).toEqual([
      "fake-codex",
      "chatgpt-only",
    ]);
    // A key has no plan limits.
    expect(await t.a.limits?.read(ctx("apiKey"))).toBeNull();
  });

  // quirk: CODEX-024, OPENROUTER-005
  it("refuses before turn/start when Codex opens a thread on the key on another provider", async () => {
    const t = setup({ turns: DONE, startProvider: "openai" });
    const err = await t.a.open(opts("apiKey")).catch((e: unknown) => e);
    expect(isProviderError(err, "billingAmbiguous")).toBe(true);
    expect(t.methods()).not.toContain("turn/start");
  });

  // quirk: CODEX-064
  it("moves a thread between the key and the sign-in on resume, and never bills it unchecked", async () => {
    const onKey = setup({
      threadId: "t-1",
      turns: [],
      resumeTurns: DONE,
      modelProvider: OPENAI_KEY_MODEL_PROVIDER,
    });
    const back = await onKey.a.resume("t-1", opts("subscription"));
    expect(onKey.params("thread/resume").modelProvider).toBe("openai");
    expect(back.init.auth.billing).toBe("subscription");
    await turn(back);

    const onPlan = setup({
      threadId: "t-2",
      turns: [],
      resumeTurns: DONE,
      modelProvider: "openai",
    });
    const over = await onPlan.a.resume("t-2", opts("apiKey"));
    expect(onPlan.params("thread/resume").modelProvider).toBe(OPENAI_KEY_MODEL_PROVIDER);
    expect(over.init.auth.billing).toBe("apiKey");
    await turn(over);
  });

  // quirk: CODEX-062
  it("plays the recorded turn: Codex sent the key as the bearer, and the command saw it blank", async () => {
    const dir = new URL("../../fixtures/openai-key/", import.meta.url);
    const upstream = JSON.parse(readFileSync(new URL("loopback-upstream.json", dir), "utf8")) as {
      path: string;
      bearerIsKey: boolean;
      headers?: string[];
    }[];
    expect(upstream.every((r) => r.bearerIsKey)).toBe(true);
    expect(upstream.flatMap((r) => r.headers ?? [])).not.toContain("chatgpt-account-id");
    const { threadId, turn: played } = turnFromFixture(
      readFixture(fileURLToPath(new URL("loopback.jsonl", dir))),
    );
    const t = setup({ threadId, turns: [played] });
    const s = await t.a.open(opts("apiKey"));
    const events = await new TurnReader(s.send({ text: "Run it, then say done." })).finish(5_000);
    await s.close();
    expect(turnStreamProblems(events)).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: "turn.ended", status: "completed" });
    expect(JSON.stringify(events)).toContain("KEY=[]");
  });
});
