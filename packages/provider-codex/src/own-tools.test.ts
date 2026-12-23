// The user's own MCP tools at Ask first: what a thread is told about each place one can come from,
// and a recorded turn of the installed Codex, played through the adapter.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ProviderSession, readFixture, TurnReader } from "@mythra/provider-kit";
import { afterAll, expect, it } from "vitest";
import { askingConfig, type OwnTools } from "./own-tools.ts";
import { pluginsOnDisk } from "./plugins.ts";
import {
  FakeCodex,
  type FakeServerScript,
  FIXTURES_DIR,
  fakeOpenOptions,
  recordedScript,
} from "./testing/fake-script.ts";
import { writePlugin } from "./testing/plugin.ts";
import type { JsonObject } from "./wire.ts";

const fake = new FakeCodex();
afterAll(() => fake.cleanup());

const MAILER = "mailer@openai-curated-remote";
const prompt = { default_tools_approval_mode: "prompt" };

/** What the fake Codex was sent: a method (or the id of a question it asked) and its params. */
function sent(script: FakeServerScript): [string, JsonObject][] {
  const lines = readFileSync(script.logPath ?? "", "utf8")
    .trim()
    .split("\n");
  return lines.map((l) => [l.split(" ")[0] ?? "", JSON.parse(l.slice(l.indexOf(" ") + 1))]);
}

// One turn in a folder Codex didn't know yet, recorded with a stand-in for everything it reaches.
// Every tool says it only reads, so Codex ran each unasked before.
// quirk: CODEX-048, CODEX-071, CODEX-072
it("at Ask first every tool of the user's own asks, unless they allowed it", async () => {
  const script = { ...recordedScript("asktools"), logPath: fake.path("asktools.txt") };
  const codexHome = fake.path("home");
  writePlugin(codexHome, MAILER, { post: { url: "http://127.0.0.1:9/mcp" } });
  const [init] = script.replies?.initialize ?? [];
  const replies = { ...script.replies, initialize: [{ ...(init as JsonObject), codexHome }] };
  const s = await fake
    .adapter({ ...script, replies })
    .open(fakeOpenOptions({ permissionMode: "ask" }));
  const r = new TurnReader(s.send({ text: "Use your tools." }));

  // `words` is in their config, `lines` in the project's, `post` is a plugin's and `calendar` an app.
  const asked: string[] = [];
  const seen = new Set<string>();
  for (const optionId of ["acceptForSession", "accept", "accept", "decline"]) {
    const q = await r.waitFor("request.opened", 5_000, (e) => !seen.has(e.requestId));
    seen.add(q.requestId);
    asked.push(q.prompt.kind === "approval" ? q.prompt.title : "");
    await s.respond(q.requestId, { kind: "approval", optionId });
  }
  const events = await r.finish(5_000);
  await s.close();
  expect(asked).toEqual([
    'Allow the words MCP server to run tool "count_words"?',
    'Allow the lines MCP server to run tool "count_lines"?',
    'Allow the post MCP server to run tool "look_up"?',
    'Allow calendar to run tool "calendar_list_events"?',
  ]);
  const ran = events.flatMap((e) => (e.type === "tool.started" ? [e.mcp?.tool] : []));
  // Allowed for the thread, the first runs again; allowed for good in their config, the third runs.
  expect(ran.slice(0, 3)).toEqual(["count_words", "count_words", "list_words"]);

  // The recording is what the adapter sends today; if it isn't, record it again.
  const frames = readFixture(join(FIXTURES_DIR, "asktools.jsonl")).frames;
  const recorded = frames.flatMap((f) => (f.dir === "in" ? [f.data as JsonObject] : []));
  const now = sent(script);
  const answers = recorded.flatMap((f) => (f.method ? [] : [f.result]));
  expect(answers).toHaveLength(5);
  expect(now.flatMap(([m, body]) => (m.startsWith("response:") ? [body] : []))).toEqual(answers);
  // The project's own server is only known once Codex trusts the folder, so the thread starts twice.
  const configs = recorded
    .filter((f) => f.method === "thread/start")
    .map((f) => (f.params as JsonObject).config);
  expect(configs).toHaveLength(2);
  expect(now.flatMap(([m, body]) => (m === "thread/start" ? [body.config] : []))).toEqual(configs);
  expect(now.map(([m]) => m)).toContain("thread/unsubscribe");
});

// Recorded: one session in two processes. The first was allowed `notes.txt` and a tool "for this
// session"; in the second Codex asks about both again, and about `other.txt`.
// quirk: CODEX-083
it("what was allowed for the session still is after a resume, and nothing more", async () => {
  const script = { ...recordedScript("allowed"), logPath: fake.path("allowed.txt") };
  const opened = await fake.adapter(script).open(fakeOpenOptions({ permissionMode: "ask" }));
  const run = async (s: ProviderSession, answers: string[]) => {
    const r = new TurnReader(s.send({ text: "Use your tools." }));
    const asked: unknown[] = [];
    const seen = new Set<string>();
    for (const optionId of answers) {
      const q = await r.waitFor("request.opened", 5_000, (e) => !seen.has(e.requestId));
      seen.add(q.requestId);
      asked.push(q.prompt.kind === "approval" && (q.prompt.paths ?? q.prompt.action));
      await s.respond(q.requestId, { kind: "approval", optionId });
    }
    const events = await r.finish(5_000);
    expect(events.filter((e) => e.type === "request.opened")).toHaveLength(answers.length);
    await s.close();
    return asked;
  };
  const notes = ["C:\\work\\project\\notes.txt"];
  const other = ["C:\\work\\project\\other.txt"];
  const forSession = ["acceptForSession", "acceptForSession"];
  expect(await run(opened, forSession)).toEqual([notes, "mcpTool"]);
  const resume = (sessionGrants: readonly string[]) =>
    fake
      .adapter(script)
      .resume(opened.init.sessionId, fakeOpenOptions({ permissionMode: "ask", sessionGrants }));
  expect(await run(await resume(opened.sessionGrants ?? []), ["accept"])).toEqual([other]);
  // Without what was kept, Codex's questions all reach the user.
  const all = ["accept", "accept", "accept"];
  expect(await run(await resume([]), all)).toEqual([notes, other, "mcpTool"]);
});

it("the other levels start as before, without asking Codex about its config", async () => {
  for (const permissionMode of ["read-only", "auto", "full"]) {
    const script = { turns: [], logPath: fake.path(`${permissionMode}.txt`) };
    await (await fake.adapter(script).open(fakeOpenOptions({ permissionMode }))).close();
    const start = sent(script).filter(([m]) => /^(config|plugin|thread\/start)/.test(m));
    expect(start).toEqual([["thread/start", expect.anything()]]);
    expect(Object.keys(start[0]?.[1].config as JsonObject)).toEqual(["agents", "features"]);
  }
});

const told = (own: Partial<OwnTools>) =>
  askingConfig({ config: {}, onDisk: new Map(), installed: [], mine: ["mythra"], ...own });

// Modes as Codex has them: `approve` never asks, `prompt` always does, and with `auto` or `writes`
// it goes by what the tool says about itself. The one nearest to a tool counts.
// quirk: CODEX-072
it("keeps what the user allowed for good, and asks wherever Codex would decide", () => {
  const tools = {
    allowed: { approval_mode: "approve" },
    decided: { approval_mode: "auto" },
    unset: { enabled: true },
  };
  const asks = { decided: { approval_mode: "prompt" } };
  const mcp_servers = {
    plain: { command: "x" },
    writes: { command: "x", default_tools_approval_mode: "writes", tools },
    allowed: { command: "x", default_tools_approval_mode: "approve", tools },
    mythra: { command: "x" },
  };
  const apps = {
    _default: null,
    plain: { enabled: true, default_tools_approval_mode: null, links: null, tools: null },
    own: {
      default_tools_approval_mode: "auto",
      links: { work: { default_tools_approval_mode: "writes" } },
      tools,
    },
    allowed: { default_tools_approval_mode: "approve" },
    // Named without a word about it, an app that's off would be on again.
    off: { enabled: false, default_tools_approval_mode: "auto" },
  };
  expect(told({ config: { mcp_servers, apps } })).toEqual({
    mcp_servers: {
      plain: prompt,
      writes: { ...prompt, tools: asks },
      allowed: { tools: asks },
    },
    plugins: { _default: { enabled: false } },
    apps: {
      _default: prompt,
      own: { ...prompt, links: { work: prompt }, tools: asks },
      off: { enabled: false },
    },
  });
  const everyApp = { _default: { enabled: true, default_tools_approval_mode: "approve" } };
  expect(told({ config: { apps: everyApp } })).not.toHaveProperty("apps");
});

// quirk: CODEX-072
it("names each plugin that's on with its servers, and keeps every other one off", () => {
  // What a plugin's maker allowed isn't what the user allowed.
  const made = { mail: { url: "x", tools: { send: { approval_mode: "approve" } } }, extra: {} };
  const asks = { ...prompt, tools: { send: { approval_mode: "prompt" } } };
  const onDisk = new Map([
    ["user@m", made],
    ["account@m", made],
    ["default@m", made],
    ["off@m", made],
    ["unused@m", made],
  ]);
  const allowed = { mail: { default_tools_approval_mode: "approve" } };
  const plugins = {
    "user@m": { enabled: true, mcp_servers: allowed },
    "default@m": {},
    "off@m": { enabled: false },
    "missing@m": { enabled: true },
  };
  const installed = ["account@m", "arriving@m"];
  expect(told({ config: { plugins }, onDisk, installed }).plugins).toEqual({
    _default: { enabled: false },
    "user@m": { enabled: true, mcp_servers: { extra: prompt } },
    "default@m": { enabled: true, mcp_servers: { mail: asks, extra: prompt } },
    "account@m": { enabled: true, mcp_servers: { mail: asks, extra: prompt } },
    // Their servers can't be named, and they could join the running thread.
    "missing@m": { enabled: false },
    "arriving@m": { enabled: false },
  });
  // Off by the user's own default.
  const off = { ...plugins, _default: { enabled: false } };
  expect(told({ config: { plugins: off }, onDisk }).plugins).not.toHaveProperty("default@m");
});

// Codex reads a plugin's servers from its manifest, from the file that names, or from `.mcp.json`.
// quirk: CODEX-072
it("finds a plugin's servers wherever Codex would", async () => {
  const home = fake.path("plugins-home");
  writePlugin(home, "versions@m", { one: {} });
  writePlugin(home, "versions@m", { two: {} }, "2.0.0");
  const write = (path: string, data: unknown) => {
    const file = join(home, "plugins", "cache", "m", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(data));
  };
  write("inline/1/plugin.json", { mcpServers: { inline: {} } });
  write("file/1/.claude-plugin/plugin.json", { mcpServers: "./servers.json" });
  write("file/1/servers.json", { listed: {} });
  write("skills/1/.codex-plugin/plugin.json", { name: "skills" });
  const found = [...(await pluginsOnDisk(home))].map(([id, servers]) => [id, Object.keys(servers)]);
  expect(Object.fromEntries(found)).toEqual({
    "versions@m": ["one", "two"],
    "inline@m": ["inline"],
    "file@m": ["listed"],
    "skills@m": [],
  });
  expect(await pluginsOnDisk(join(home, "nowhere"))).toEqual(new Map());
});
