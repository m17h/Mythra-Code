// Session, runtime and supervisor behaviour against the fake app-server, for the codex.md cases
// that need a live process: delivery unknown, billing checks, injection, restarts.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  isProviderError,
  type ProviderSession,
  readFixture,
  type SessionEvent,
  TurnReader,
} from "@mythra/provider-kit";
import { afterAll, describe, expect, it, vi } from "vitest";
import { isDeliveryUnknown } from "./connection.ts";
import {
  delta,
  FakeCodex,
  type FakeServerScript,
  FIXTURES_DIR,
  fakeOpenOptions,
  note,
  started,
} from "./testing/fake-script.ts";

const fake = new FakeCodex();
afterAll(() => fake.cleanup());

let logs = 0;
function logged(script: FakeServerScript): {
  script: FakeServerScript;
  methods: () => string[];
  lines: () => string[];
  /** What the first request of this method was sent with. */
  params: (method: string) => Record<string, unknown>;
} {
  const path = fake.path(`log-${++logs}.txt`);
  const lines = () => (existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : []);
  return {
    script: { ...script, logPath: path },
    lines,
    methods: () => lines().map((l) => l.split(" ")[0] ?? ""),
    params: (method) => {
      const line = lines().find((l) => l.startsWith(`${method} `));
      return JSON.parse(line?.slice(method.length + 1) ?? "null");
    },
  };
}
const hold = (id: string) => ({
  id,
  steps: [{ reply: true as const }, started(id), { awaitInterrupt: true as const }],
});

describe("codex sessions", () => {
  // quirk: CODEX-001
  it("a turn in flight when Codex dies is never resent; a lost read is retried once", async () => {
    const log = logged({
      turns: [{ id: "u1", steps: [started("u1"), delta("u1", "m", "hi"), { exit: 9 }] }],
    });
    const a = fake.adapter(log.script);
    const s = await a.open(fakeOpenOptions());
    const end = (await new TurnReader(s.send({ text: "go" })).finish(5_000)).at(-1);
    expect(end).toMatchObject({
      status: "failed",
      cause: "processExited",
      error: { kind: "crash" },
    });
    expect(end).not.toHaveProperty("notAccepted");
    expect(log.methods().filter((m) => m === "turn/start")).toHaveLength(1);

    const crash = logged({
      turns: [],
      crashOnMethod: "model/list",
      crashOnceFile: fake.path("crashed-once"),
    });
    const models = await fake.adapter(crash.script).models({
      env: process.env,
      platform: process.platform,
      homeDir: "",
      launcher: fakeOpenOptions().launcher,
    });
    expect(models.map((m) => m.id)).toEqual(["fake-codex"]);
    expect(crash.methods().filter((m) => m === "model/list")).toHaveLength(2);
  });

  // quirk: CODEX-015
  it("ends a turn Codex broke off and never completed, with the reason Codex gave", async () => {
    const error = { message: "You've hit your limit.", codexErrorInfo: "usageLimitExceeded" };
    const steps = [
      started("u1"),
      note("thread/status/changed", { status: { type: "systemError" } }),
      note("error", { turnId: "u1", willRetry: false, error }),
      { awaitInterrupt: true as const },
    ];
    const a = fake.adapter({ turns: [{ id: "u1", steps }] }, { failGraceMs: 50 });
    const s = await a.open(fakeOpenOptions());
    const end = (await new TurnReader(s.send({ text: "go" })).finish(5_000)).at(-1);
    expect(end).toMatchObject({
      status: "failed",
      error: { kind: "usageLimit", message: "You've hit your limit." },
    });
    await s.close();
  });

  // quirk: CODEX-003
  it("shared mode refuses an API-key account before thread/start, and never signs in or out", async () => {
    const log = logged({
      turns: [],
      account: { account: { type: "apiKey" }, requiresOpenaiAuth: true },
    });
    const err = await fake
      .adapter(log.script)
      .open(fakeOpenOptions())
      .catch((e: unknown) => e);
    expect(isProviderError(err, "billingAmbiguous")).toBe(true);
    expect(log.methods()).not.toContain("thread/start");

    const ok = logged({ turns: [] });
    const a = fake.adapter(ok.script);
    const s = await a.open(fakeOpenOptions());
    const rt = a.supervisor.runtimes(
      await a.profileKey(fakeOpenOptions().env, fakeOpenOptions().launcher),
    )[0];
    for (const m of ["account/logout", "config/value/write"]) {
      await expect(rt?.request(m, {})).rejects.toMatchObject({ code: "unsupported" });
    }
    await s.close();
    expect(ok.methods().some((m) => /login|logout|config\//.test(m))).toBe(false);
  });

  // quirk: CODEX-005, CODEX-006, CODEX-007, CODEX-021, CODEX-032, CODEX-037, CODEX-069
  it("puts every setting in the thread and turn params; MCP is injected per thread", async () => {
    const log = logged({ turns: [{ id: "u1", steps: [{ complete: "completed" }] }] });
    const s = await fake.adapter(log.script).open(
      fakeOpenOptions({
        mcpServers: [
          {
            name: "mythra",
            url: "http://127.0.0.1:9/mcp",
            headers: { Authorization: "Bearer tok-123" },
          },
        ],
      }),
    );
    await new TurnReader(s.send({ text: "hi" })).finish(5_000);
    await s.close();
    const { params } = log;
    expect(params("initialize").capabilities).toMatchObject({ experimentalApi: true });
    expect(params("thread/start")).toMatchObject({
      cwd: process.cwd(),
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
      config: {
        agents: { enabled: false },
        features: { multi_agent_v2: false },
        mcp_servers: {
          mythra: {
            url: "http://127.0.0.1:9/mcp",
            http_headers: { Authorization: "Bearer tok-123" },
            tool_timeout_sec: 3900,
            default_tools_approval_mode: "approve",
          },
        },
      },
    });
    // The turn names its own folder, so it never runs where the app-server started.
    // quirk: CODEX-057
    expect(params("turn/start")).toMatchObject({
      cwd: process.cwd(),
      model: "fake-codex",
      effort: "low",
      sandboxPolicy: {
        type: "workspaceWrite",
        writableRoots: expect.arrayContaining([process.cwd()]),
      },
    });
  });

  // quirk: CODEX-071
  it("a second opinion starts without the user's own MCP servers, apps and plugins", async () => {
    const review = (replies: Record<string, unknown[]>) => {
      const log = logged({ turns: [], replies });
      const frames: unknown[] = [];
      const recorder = {
        path: "",
        record: (_: string, data: unknown) => void frames.push(data),
        close: async () => {},
      };
      const o = fakeOpenOptions({ permissionMode: "read-only", readsOnly: true, recorder });
      return { log, frames, session: fake.adapter(log.script).open(o) };
    };
    const env = { TOKEN: "secret" };
    const mcp_servers = { notes: { command: "notes", env }, "my server": { url: "http://x" } };
    const { log, frames, session } = review({ "config/read": [{ config: { mcp_servers } }] });
    await (await session).close();
    // The project's own servers count too, so Codex is asked about this folder.
    expect(log.params("config/read")).toMatchObject({ cwd: process.cwd() });
    expect(log.params("thread/start").config).toEqual({
      agents: { enabled: false },
      features: {
        multi_agent_v2: false,
        apps: false,
        plugins: false,
        image_generation: false,
        default_mode_request_user_input: false,
      },
      web_search: "disabled",
      mcp_servers: { notes: { enabled: false }, "my server": { enabled: false } },
    });
    // What Codex says about the servers has their env in it, and never gets into a recording.
    expect(JSON.stringify(frames)).toContain("thread/start");
    expect(JSON.stringify(frames)).not.toContain("secret");

    // Without that answer nothing starts: the servers would come along unnoticed.
    const blind = review({ "config/read": [{}] });
    await expect(blind.session).rejects.toMatchObject({ code: "protocol" });
    expect(blind.log.methods()).not.toContain("thread/start");
  });

  // quirk: CODEX-067
  it("starts a one-off session ephemeral, so it isn't saved to the user's Codex history", async () => {
    const started = async (ephemeral: boolean) => {
      const log = logged({ turns: [] });
      const s = await fake
        .adapter(log.script)
        .open(fakeOpenOptions(ephemeral ? { ephemeral } : {}));
      await s.close();
      const line = log.lines().find((l) => l.startsWith("thread/start ")) ?? "";
      return JSON.parse(line.slice("thread/start ".length)) as { ephemeral?: boolean };
    };
    expect((await started(true)).ephemeral).toBe(true);
    expect((await started(false)).ephemeral).toBeUndefined();
  });

  // quirk: CODEX-010
  it("refuses an answer to a request Codex already resolved, without writing it", async () => {
    const req = {
      id: 0,
      method: "item/fileChange/requestApproval",
      params: { threadId: "thr-fake-1", turnId: "u1", itemId: "f" },
    };
    const log = logged({
      turns: [
        {
          id: "u1",
          steps: [
            started("u1"),
            { out: req },
            note("serverRequest/resolved", { requestId: 0 }),
            { awaitInterrupt: true },
          ],
        },
      ],
    });
    const s = await fake.adapter(log.script).open(fakeOpenOptions());
    const r = new TurnReader(s.send({ text: "edit" }));
    const opened = await r.waitFor("request.opened", 5_000);
    await r.waitFor("request.withdrawn", 5_000);
    await expect(
      s.respond(opened.requestId, { kind: "approval", optionId: "accept" }),
    ).rejects.toMatchObject({ code: "unknownRequest" });
    await s.interrupt();
    await r.finish(5_000);
    await s.close();
    expect(log.methods().filter((m) => m.startsWith("response:"))).toEqual([]);
  });

  // quirk: CODEX-017
  it("refuses malformed text before any I/O", async () => {
    const log = logged({ turns: [] });
    const s = await fake.adapter(log.script).open(fakeOpenOptions());
    expect(() => s.send({ text: "bad \uD800 surrogate" })).toThrow(/malformed/);
    await s.close();
    expect(log.methods()).not.toContain("turn/start");
  });

  // quirk: CODEX-026
  it("keeps config warnings out of the transcript and in runtime health", async () => {
    const warning = {
      out: {
        method: "configWarning",
        params: { summary: "[features].multi_agent is deprecated", details: null },
      },
    };
    const a = fake.adapter({
      turns: [{ id: "u1", steps: [started("u1"), warning, { complete: "completed" }] }],
    });
    const s = await a.open(fakeOpenOptions());
    const events = await new TurnReader(s.send({ text: "hi" })).finish(5_000);
    expect(events.some((e) => e.type === "diagnostic")).toBe(false);
    const rt = a.supervisor.runtimes(
      await a.profileKey(fakeOpenOptions().env, fakeOpenOptions().launcher),
    )[0];
    expect(rt?.health.configWarnings).toEqual(["[features].multi_agent is deprecated"]);
    await s.close();
  });

  // quirk: CODEX-024, CODEX-039
  it("takes billing from the thread's native provider, and won't resume a thread running elsewhere", async () => {
    const s = await fake
      .adapter({ turns: [], modelProvider: "my-proxy" })
      .resume("thr-fake-1", fakeOpenOptions());
    expect(s.init.auth).toMatchObject({ billing: "unknown" });
    await s.close();
    const missing = await fake
      .adapter({ turns: [] })
      .resume("thr-nope", fakeOpenOptions())
      .catch((e: unknown) => e);
    expect(isProviderError(missing, "resumeFailed")).toBe(true);
    // A crash while asking isn't Codex saying the thread is gone: the conversation isn't given up.
    const crashed = await fake
      .adapter({ turns: [], crashOnMethod: "thread/read", crashOnceFile: fake.path("read-crash") })
      .resume("thr-fake-1", fakeOpenOptions())
      .catch((e: unknown) => e);
    expect(isProviderError(crashed, "closed")).toBe(true);
  });

  // quirk: CODEX-078
  it("passes on what a resumed thread had used before, outside any turn", async () => {
    const fx = readFixture(join(FIXTURES_DIR, "resume.jsonl"));
    const frames = fx.frames.map((f) => f.data as { method?: string; params?: object });
    const resumed = frames.findIndex((f) => f.method === "thread/resume");
    const replay = frames.slice(resumed).find((f) => f.method === "thread/tokenUsage/updated");
    const params = { ...replay?.params, threadId: "thr-fake-1" };
    const events: SessionEvent[] = [];
    const s = await fake
      .adapter({ turns: [], afterResume: { ...replay, params } })
      .resume("thr-fake-1", fakeOpenOptions({ onSessionEvent: (e) => events.push(e) }));
    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: "unsolicited",
        event: {
          type: "usage",
          usage: expect.objectContaining({ inputTokens: 120, outputTokens: 12 }),
        },
      }),
    );
    await s.close();
  });

  it("writes nothing for a turn whose session closes while the account is checked", async () => {
    const log = logged({ turns: [hold("u1")] });
    const a = fake.adapter(log.script);
    // The other session keeps the process both share alive.
    const other = await a.open(fakeOpenOptions());
    const s = await a.open(fakeOpenOptions());
    const turn = new TurnReader(s.send({ text: "go" }));
    await s.close();
    expect((await turn.finish(5_000)).at(-1)).toMatchObject({
      type: "turn.ended",
      notAccepted: true,
    });
    const next = new TurnReader(other.send({ text: "mine" }));
    await next.waitFor("turn.started", 5_000);
    expect(log.methods().filter((m) => m === "turn/start")).toHaveLength(1);
    await other.close();
  });

  // quirk: CODEX-011
  it("resumes a thread loaded with other bindings in a process of its own", async () => {
    const log = logged({ turns: [hold("u1")] });
    const a = fake.adapter(log.script);
    const first: ProviderSession = await a.open(fakeOpenOptions());
    const other = await a.resume(
      first.init.sessionId,
      fakeOpenOptions({ instructions: ["new layer"] }),
    );
    expect(log.methods().filter((m) => m === "initialize")).toHaveLength(2);
    await Promise.all([first.close(), other.close()]);
  });

  // quirk: CODEX-051
  it("a Stop ends the turn only after the commands it left running are terminated", async () => {
    const command = (id: string) =>
      note("item/started", {
        turnId: "u1",
        item: {
          type: "commandExecution",
          id,
          command: "ping -n 40 127.0.0.1",
          status: "inProgress",
        },
      });
    const log = logged({
      backgroundTerminals: [
        { itemId: "earlier-turn", processId: "7" },
        { itemId: "cmd-1", processId: "42" },
      ],
      turns: [
        {
          id: "u1",
          steps: [{ reply: true }, started("u1"), command("cmd-1"), { awaitInterrupt: true }],
        },
      ],
    });
    const s = await fake.adapter(log.script).open(fakeOpenOptions());
    const reader = new TurnReader(s.send({ text: "go" }));
    await reader.waitFor("tool.started", 5_000);
    await s.interrupt();
    expect((await reader.finish(5_000)).at(-1)).toMatchObject({
      type: "turn.ended",
      status: "interrupted",
    });
    const tail = log.lines().slice(log.methods().indexOf("turn/interrupt"));
    expect(tail.map((l) => l.split(" ")[0])).toEqual([
      "turn/interrupt",
      "thread/backgroundTerminals/list",
      "thread/backgroundTerminals/terminate",
    ]);
    expect(tail[2]).toContain('"processId":"42"'); // the earlier turn's terminal is left alone
    await s.close();
  });

  // quirk: CODEX-013
  it("says a command runs in the background until Codex lists none", async () => {
    const busy = await fake
      .adapter({ turns: [], backgroundTerminals: [{ itemId: "dev-server", processId: "7" }] })
      .open(fakeOpenOptions());
    const idle = await fake.adapter({ turns: [] }).open(fakeOpenOptions());
    expect([await busy.backgroundWork?.(), await idle.backgroundWork?.()]).toEqual([true, false]);
    await Promise.all([busy.close(), idle.close()]);
  });

  // quirk: CODEX-042, CODEX-043
  it("restarts a crashed runtime once, then pauses; refreshes only when idle", async () => {
    const a = fake.adapter(
      { turns: [hold("u1")], exitAfterMs: 400 },
      { supervisorOptions: { idleMs: 60_000, restartGraceMs: 20, closeGraceMs: 300 } },
    );
    const o = fakeOpenOptions();
    const key = await a.profileKey(o.env, o.launcher);
    const events: SessionEvent[] = [];
    const s1 = await a.open({ ...o, onSessionEvent: (e) => events.push(e) });
    expect(await a.supervisor.restartWhenIdle(key)).toBe("busy");
    await new TurnReader(s1.send({ text: "x" })).finish(5_000);
    expect(events.some((e) => e.type === "exited")).toBe(true);
    const s2 = await a.open(o);
    await new TurnReader(s2.send({ text: "y" })).finish(5_000);
    const again = await a.open(o).catch((e: unknown) => e);
    expect(a.supervisor.status(key)).toBe("paused");
    expect(isProviderError(again, "closed")).toBe(true);
    expect(isDeliveryUnknown(again)).toBe(false);
    // The pause ends by itself: Codex needn't stay dead until Mythra restarts.
    const later = Date.now() + 61_000;
    const now = vi.spyOn(Date, "now").mockReturnValue(later);
    expect(a.supervisor.status(key)).toBe("idle");
    now.mockRestore();
  });
});
