// The Cursor adapter and session against the fake `cursor-agent acp`: what each permission mode
// answers by itself, Stop with a request open, sign-in and API-key guards, and the settings,
// folder and environment each Cursor process gets. Cases from docs/providers/cursor.md.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createProcessLauncher,
  type DetectContext,
  type FrameRecorder,
  isProviderError,
  MCP_INSTRUCTIONS_HEADER,
  type ProcessLauncher,
  type ProcessSpec,
  type ProviderProcess,
  type ProviderSession,
  type RawFrame,
  TurnReader,
} from "@mythra/provider-kit";
import { afterAll, describe, expect, it } from "vitest";
import { authFilePath } from "./home.ts";
import {
  FAKE_MODELS,
  FAKE_VERSION,
  FakeCursor,
  type FakeStep,
  fakeOpenOptions,
  fixtureTurn,
  request,
  say,
} from "./testing/fake-script.ts";

const fake = new FakeCursor();
afterAll(() => fake.cleanup());

const WAIT = 10_000;
const ctx = (): DetectContext => ({
  env: process.env,
  platform: process.platform,
  homeDir: homedir(),
  launcher: createProcessLauncher(),
});
type Logged = { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown };
const log = (path: string): Logged[] =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Logged);
const sent = (path: string, method: string) => log(path).filter((m) => m.method === method);
/** Mythra's answer to the agent request with this id. */
const answer = (path: string, id: number) =>
  log(path).find((m) => m.method === undefined && m.id === id && "result" in m)?.result;
const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });

const ask = (id: number, toolCall: Record<string, unknown>): FakeStep[] =>
  request(id, "session/request_permission", {
    toolCall: { status: "pending", ...toolCall },
    options: [
      { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
      { optionId: "allow-always", name: "Allow always", kind: "allow_always" },
      { optionId: "reject-once", name: "Reject", kind: "reject_once" },
    ],
  });
const shell = (cmd: string) => ({ toolCallId: `c-${cmd}`, title: `\`${cmd}\``, kind: "execute" });

it("sends feedback as quotes ahead of the text", async () => {
  const logPath = fake.path("feedback.log");
  const a = fake.adapter({ logPath, turns: [{ steps: [say("Right."), { end: "end_turn" }] }] });
  const s = await a.open(fakeOpenOptions(fake));
  const feedback = [{ text: "Tests pass." }];
  await new TurnReader(s.send({ text: "One failed.", feedback })).finish(WAIT);
  await s.close();
  const text = "Feedback on this part of your earlier reply:\n\n> Tests pass.\n\nOne failed.";
  expect(sent(logPath, "session/prompt")[0]?.params?.prompt).toEqual([{ type: "text", text }]);
});

it("answers what Cursor only tells it with an empty result, not a refusal", async () => {
  // quirk: CURSOR-026
  const logPath = fake.path("native-task.log");
  const { sessionId, turn } = fixtureTurn("native-task");
  const s = await fake.adapter({ logPath, sessionId, turns: [turn] }).open(fakeOpenOptions(fake));
  await new TurnReader(s.send({ text: "Go" })).finish(WAIT);
  await s.close();
  expect([0, 1, 2].map((id) => answer(logPath, id))).toEqual([{}, {}, {}]);
});

describe("permission modes", () => {
  it("Read-only runs Cursor's Ask mode and denies requests without asking", async () => {
    // quirk: CURSOR-007
    const logPath = fake.path("readonly.log");
    const a = fake.adapter({
      logPath,
      turns: [{ steps: [...ask(0, shell("rm -rf build")), say("Denied."), { end: "end_turn" }] }],
    });
    const s = await a.open(fakeOpenOptions(fake, { permissionMode: "readOnly" }));
    const events = await new TurnReader(s.send({ text: "Clean up." })).finish(WAIT);
    await s.close();
    expect(events.some((e) => e.type === "request.opened")).toBe(false);
    expect(sent(logPath, "session/set_mode").map((m) => m.params?.modeId)).toEqual(["ask"]);
    expect(answer(logPath, 0)).toEqual(selected("reject-once"));
  });

  it("Full access allows each request once by itself and never saves it", async () => {
    // quirk: CURSOR-017, CURSOR-008
    const logPath = fake.path("full.log");
    const a = fake.adapter({
      logPath,
      turns: [{ steps: [...ask(0, shell("npm install")), say("Done."), { end: "end_turn" }] }],
    });
    const s = await a.open(fakeOpenOptions(fake, { permissionMode: "full" }));
    const events = await new TurnReader(s.send({ text: "Install." })).finish(WAIT);
    await s.close();
    expect(events.some((e) => e.type === "request.opened")).toBe(false);
    expect(sent(logPath, "session/set_mode").map((m) => m.params?.modeId)).toEqual(["agent"]);
    expect(answer(logPath, 0)).toEqual(selected("allow-once"));
  });

  it("allows Mythra's own MCP tools, asks for others, and never records the MCP token", async () => {
    // quirk: CURSOR-021
    const frames: RawFrame[] = [];
    const recorder: FrameRecorder = {
      path: "memory",
      record: (dir, data) => frames.push({ t: 0, dir, data }),
      close: async () => {},
    };
    const logPath = fake.path("mcp.log");
    const mine = { toolCallId: "m1", title: "mythra: delegate", kind: "other" };
    const a = fake.adapter({
      logPath,
      turns: [
        {
          steps: [
            {
              update: {
                sessionUpdate: "tool_call",
                ...mine,
                status: "pending",
                rawInput: { providerIdentifier: "mythra", toolName: "delegate", args: {} },
              },
            },
            ...ask(0, mine),
            ...ask(1, { toolCallId: "g1", title: "github: create_issue", kind: "other" }),
            say("Done."),
            { end: "end_turn" },
          ],
        },
      ],
    });
    const mcp = {
      name: "mythra",
      url: "http://127.0.0.1:9/mcp",
      headers: { Authorization: "Bearer tok-123" },
    };
    const s = await a.open(fakeOpenOptions(fake, { recorder, mcpServers: [mcp] }));
    const r = new TurnReader(s.send({ text: "Delegate it." }));
    const req = await r.waitFor("request.opened", WAIT);
    expect(req.prompt).toMatchObject({ action: "mcpTool", title: "github: create_issue" });
    await s.respond(req.requestId, { kind: "approval", optionId: "reject-once" });
    await r.finish(WAIT);
    await s.close();
    expect(answer(logPath, 0)).toEqual(selected("allow-once"));
    expect(answer(logPath, 1)).toEqual(selected("reject-once"));
    expect(sent(logPath, "session/new")[0]?.params?.mcpServers).toEqual([
      {
        type: "http",
        name: "mythra",
        url: mcp.url,
        headers: [
          { name: "Authorization", value: "Bearer tok-123" },
          // quirk: CURSOR-018
          { name: MCP_INSTRUCTIONS_HEADER, value: "1" },
        ],
      },
    ]);
    expect(frames.length).toBeGreaterThan(0);
    expect(JSON.stringify(frames)).not.toContain("tok-123");
  });
});

// quirk: CURSOR-032
it("what was allowed for the session still is after a resume, and nothing more", async () => {
  const logPath = fake.path("allowed.log");
  const sessionId = "5e0a7f0e-1111-4222-8333-944445555777";
  const end = { end: "end_turn" };
  const a = fake.adapter({
    logPath,
    sessionId,
    knownSessions: [sessionId],
    turns: [{ steps: [...ask(0, shell("npm test")), end] }],
    // The same command, another one, and the first again though Cursor was told: it has a reason.
    resumeTurns: [
      { steps: ["npm test", "npm run x", "npm test"].flatMap((c, i) => ask(i + 1, shell(c))) },
    ].map(({ steps }) => ({ steps: [...steps, end] })),
  });
  const allow = async (s: ProviderSession, optionId: string, times: number) => {
    const r = new TurnReader(s.send({ text: "Go." }));
    const seen = new Map<string, unknown>();
    for (let i = 0; i < times; i++) {
      const q = await r.waitFor("request.opened", WAIT, (e) => !seen.has(e.requestId));
      seen.set(q.requestId, q.prompt.kind === "approval" && q.prompt.command);
      await s.respond(q.requestId, { kind: "approval", optionId });
    }
    await r.finish(WAIT);
    await s.close();
    return [...seen.values()];
  };
  const opened = await a.open(fakeOpenOptions(fake));
  expect(await allow(opened, "allow-always", 1)).toEqual(["npm test"]);
  const { sessionGrants = [] } = opened;
  const again = await a.resume(sessionId, fakeOpenOptions(fake, { sessionGrants }));
  expect(await allow(again, "allow-once", 2)).toEqual(["npm run x", "npm test"]);
  expect([1, 2, 3].map((id) => answer(logPath, id))).toEqual(
    ["allow-always", "allow-once", "allow-once"].map(selected),
  );
});

describe("the session", () => {
  it("Stop answers an open request as cancelled and ends the turn interrupted", async () => {
    const logPath = fake.path("stop.log");
    const a = fake.adapter({
      logPath,
      turns: [{ steps: [...ask(0, shell("npm publish")), say("Published."), { end: "end_turn" }] }],
    });
    const s = await a.open(fakeOpenOptions(fake));
    const r = new TurnReader(s.send({ text: "Publish." }));
    const req = await r.waitFor("request.opened", WAIT);
    await s.interrupt();
    const events = await r.finish(WAIT);
    await s.close();
    expect(events).toContainEqual({
      type: "request.withdrawn",
      requestId: req.requestId,
      reason: "cancelled",
    });
    expect(r.terminal().status).toBe("interrupted");
    expect(sent(logPath, "session/cancel")).toHaveLength(1);
    expect(answer(logPath, 0)).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("runs in the session's folder with Mythra's own Cursor settings and no key from the environment", async () => {
    // quirk: CURSOR-002, CURSOR-004, CURSOR-013
    const cwdPath = fake.path("cwd.txt");
    const envPath = fake.path("env.json");
    const a = fake.adapter({ cwdPath, envPath, turns: [] });
    const base = fakeOpenOptions(fake);
    const env = {
      ...base.env,
      CURSOR_API_KEY: "key-from-env",
      CURSOR_CONFIG_DIR: fake.path("theirs"),
    };
    await (await a.open({ ...base, env })).close();
    expect(realpathSync(readFileSync(cwdPath, "utf8"))).toBe(realpathSync(fake.work));
    const home = join(fake.dir, "mythra-cursor");
    const seen = JSON.parse(readFileSync(envPath, "utf8")) as Record<string, string>;
    expect(seen).toMatchObject({
      CURSOR_CONFIG_DIR: join(home, "config"),
      CURSOR_DATA_DIR: join(home, "data"),
      NO_COLOR: "1",
    });
    expect(seen.CURSOR_API_KEY).toBeUndefined();
  });

  it("ends a Cursor that keeps running after its input closes", async () => {
    // quirk: CURSOR-014
    const pidPath = fake.path("linger.pid");
    const s = await fake
      .adapter({ pidPath, lingerOnEof: true, turns: [] })
      .open(fakeOpenOptions(fake));
    const pid = Number(readFileSync(pidPath, "utf8"));
    await s.close();
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("a one-off session leaves no Cursor history behind", async () => {
    const s = await fake.adapter({ turns: [] }).open(fakeOpenOptions(fake, { ephemeral: true }));
    const store = join(fake.dir, "mythra-cursor", "config", "acp-sessions", s.init.sessionId);
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "store.db"), "history");
    await s.close();
    expect(existsSync(store)).toBe(false);
  });

  it("resumes with the tools, mode and model the session had, so its prompt stays the same", async () => {
    const logPath = fake.path("same.log");
    const sessionId = "5e0a7f0e-1111-4222-8333-944445555666";
    const script = { logPath, sessionId, knownSessions: [sessionId], models: FAKE_MODELS };
    const a = fake.adapter({ ...script, turns: [] });
    const o = fakeOpenOptions(fake, {
      model: "fake-smart",
      effort: "high",
      mcpServers: ["mythra", "other"].map((name) => ({
        name,
        url: "http://127.0.0.1:9/mcp",
        headers: { Authorization: "Bearer t" },
      })),
      instructions: ["## Mythra tools"],
    });
    await (await a.open(o)).close();
    const opened = log(logPath);
    await (await a.resume(sessionId, o)).close();
    const setup = (messages: Logged[]) =>
      messages
        .filter((m) => m.method?.startsWith("session/"))
        .map((m) => ({ ...m.params, method: m.method?.replace("load", "new"), sessionId: null }));
    expect(setup(opened).length).toBeGreaterThan(2);
    expect(setup(log(logPath).slice(opened.length))).toEqual(setup(opened));
  });

  it("resuming a session Cursor no longer has fails as resumeFailed, so a new one starts", async () => {
    const a = fake.adapter({ turns: [] });
    const lost = a.resume("00000000-0000-4000-8000-000000000000", fakeOpenOptions(fake));
    await expect(lost).rejects.toSatisfy((e) => isProviderError(e, "resumeFailed"));
  });
});

describe("detection", () => {
  it("reports a signed-out Cursor and never signs in", async () => {
    // quirk: CURSOR-003
    const logPath = fake.path("signedout.log");
    const a = fake.adapter({ logPath, signedOut: true, turns: [] });
    const d = await a.detect(ctx());
    expect(d).toMatchObject({ status: "signedOut", version: FAKE_VERSION });
    expect(d.error).toContain("signed out");
    await expect(a.open(fakeOpenOptions(fake))).rejects.toSatisfy((e) =>
      isProviderError(e, "signedOut"),
    );
    expect(sent(logPath, "authenticate")).toEqual([]);
  });

  it("never starts Cursor while its saved sign-in holds an API key", async () => {
    // quirk: CURSOR-004
    const userEnv = { APPDATA: fake.path("keyed-appdata") };
    const homeDir = fake.path("keyed-home");
    const auth = authFilePath(userEnv, process.platform, homeDir);
    mkdirSync(join(auth, ".."), { recursive: true });
    writeFileSync(auth, JSON.stringify({ apiKey: "crsr_test" }));
    const logPath = fake.path("keyed.log");
    const a = fake.adapter({ logPath, turns: [] }, { userEnv, homeDir });
    expect((await a.detect(ctx())).status).toBe("billingAmbiguous");
    await expect(a.open(fakeOpenOptions(fake))).rejects.toSatisfy((e) =>
      isProviderError(e, "billingAmbiguous"),
    );
    expect(existsSync(logPath)).toBe(false);
    expect(JSON.parse(readFileSync(auth, "utf8"))).toEqual({ apiKey: "crsr_test" });
  });

  it("asks a Mac's keychain for an API key too, but never for what it is", async () => {
    // quirk: CURSOR-004
    const homeDir = fake.path("mac-home");
    const started: ProcessSpec[] = [];
    const launcher: ProcessLauncher = {
      contained: false,
      spawn(spec) {
        started.push(spec);
        const exited = Promise.resolve({ code: 0, signal: null });
        return { exited, endInput() {}, kill() {} } as unknown as ProviderProcess;
      },
    };
    const a = fake.adapter({ turns: [] }, { userEnv: {}, homeDir, platform: "darwin" });
    expect((await a.detect({ ...ctx(), launcher })).status).toBe("billingAmbiguous");
    expect(started).toMatchObject([
      {
        command: "/usr/bin/security",
        args: ["find-generic-password", "-a", "cursor-user", "-s", "cursor-api-key"],
        env: { HOME: homeDir },
      },
    ]);
  });

  it("lists models with reasoning levels, marks the user's own, and applies the pick to a copy", async () => {
    // quirk: CURSOR-002, CURSOR-016
    const homeDir = fake.path("models-user");
    const home = fake.path("models-home");
    const userDir = join(homeDir, ".cursor");
    mkdirSync(userDir, { recursive: true });
    const theirs = {
      selectedModel: { modelId: "fake-smart" },
      approvalMode: "unrestricted",
      sandbox: { mode: "enabled", networkAccess: "allow" },
      permissions: { allow: ["Shell(ls)"], deny: [] },
    };
    writeFileSync(join(userDir, "cli-config.json"), JSON.stringify(theirs));
    const logPath = fake.path("models.log");
    const a = fake.adapter({ logPath, models: FAKE_MODELS, turns: [] }, { homeDir, home });
    expect((await a.detect(ctx())).status).toBe("ready");
    expect(await a.models(ctx())).toEqual([
      { id: "fake-fast", label: "Fake Fast" },
      { id: "fake-smart", label: "Fake Smart", efforts: ["low", "medium", "high"], default: true },
    ]);
    const s = await a.open(fakeOpenOptions(fake, { model: "fake-smart", effort: "high" }));
    expect(s.init.capabilities.efforts).toEqual(["low", "medium", "high"]);
    await s.close();
    const picks = sent(logPath, "session/set_config_option").map((m) => [
      m.params?.configId,
      m.params?.value,
    ]);
    expect(picks).toEqual([
      ["model", "fake-smart"],
      ["reasoning", "high"],
    ]);
    expect(JSON.parse(readFileSync(join(userDir, "cli-config.json"), "utf8"))).toEqual(theirs);
    expect(JSON.parse(readFileSync(join(home, "config", "cli-config.json"), "utf8"))).toEqual({
      ...theirs,
      approvalMode: "allowlist",
      sandbox: { mode: "disabled", networkAccess: "allow" },
      showSandboxIntro: false,
    });
  });
});
