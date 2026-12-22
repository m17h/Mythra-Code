// Replay of the recorded Codex sessions (pinned by snapshot) and the parser cases from
// docs/providers/codex.md. The parser is the code the live session runs.
import { join } from "node:path";
import {
  type EventOf,
  type NormalizedEvent,
  type RawFrame,
  readFixture,
  replayFrames,
  turnStreamProblems,
} from "@mythra/provider-kit";
import { describe, expect, it } from "vitest";
import { mapServerRequest, requestKey, responseFor } from "./approvals.ts";
import { typedCommand } from "./command.ts";
import { mcpServersConfig, modeSettings, PERMISSION_MODES, readingConfig } from "./config.ts";
import { CodexParser } from "./parser.ts";
import { FIXTURES_DIR, processesOf } from "./testing/fake-script.ts";

const T = "thr-1";
const inn = (data: unknown): RawFrame => ({ t: 0, dir: "in", data });
const out = (data: unknown): RawFrame => ({ t: 0, dir: "out", data });
const n = (method: string, params: Record<string, unknown>, threadId: string | null = T) =>
  out({ method, params: threadId === null ? params : { threadId, ...params } });
const turnStart = (id = 7) => inn({ id, method: "turn/start", params: { threadId: T, input: [] } });
const reply = (id = 7, turnId = "u1") =>
  out({ id, result: { turn: { id: turnId, status: "inProgress" } } });
const completed = (turnId = "u1", status = "completed", error: unknown = null) =>
  n("turn/completed", { turn: { id: turnId, status, error } });
const types = (events: NormalizedEvent[]) => events.map((e) => e.type);
const recording = (name: string) => readFixture(join(FIXTURES_DIR, `${name}.jsonl`));
/**
 * The events of a recording's turns, process by process: each app-server has a parser of its own.
 * Events outside a turn, such as the end of a command Mythra terminated after a Stop, aren't theirs.
 */
const replayed = (name: string) =>
  processesOf(recording(name)).map((frames) => {
    const p = new CodexParser();
    return [...frames.flatMap((f) => p.parse(f).turn), ...p.end()];
  });
const run = (frames: RawFrame[]) => replayFrames(frames, new CodexParser({ threadId: T }));

describe("recorded fixtures (codex-cli 0.177.1)", () => {
  // sandboxcwd: the command's cwd is its worktree, yet it prints `C:\`. quirk: CODEX-056
  const names = ["plain", "approval", "interrupt", "steer", "question", "usagelimit", "resume"];
  for (const name of [...names, "sandboxcwd", "askfirst"]) {
    it(`${name} replays to the pinned events`, () => {
      const processes = replayed(name);
      expect(processes.flatMap(turnStreamProblems)).toEqual([]);
      expect(processes.flat()).toMatchSnapshot();
    });
  }

  // The project asks for Codex's own sub-agents, and the model calls for one. quirk: CODEX-006
  it("ownagents: with Mythra's pins none is offered, and a call for one starts nothing", () => {
    const { offered } = recording("ownagents").header as unknown as {
      offered: Record<string, string[]>;
    };
    for (const tools of Object.values(offered)) {
      expect(tools).toContain("exec_command");
      expect(tools.filter((t) => /agent/.test(t))).toEqual([]);
    }
    expect(
      replayed("ownagents")
        .flat()
        .filter((e) => e.type === "tool.started"),
    ).toEqual([]);
  });

  // The same without the pins: one row each, open until the agent ends. quirk: CODEX-073
  it("nativeagent: an agent Codex starts itself has one row for as long as it works", () => {
    for (const events of replayed("nativeagent")) {
      const tools = events.filter((e) => e.type.startsWith("tool."));
      expect(tools).toEqual([
        expect.objectContaining({ tool: "subagent", title: "count files" }),
        {
          type: "tool.completed",
          itemId: (tools[0] as EventOf<"tool.started">).itemId,
          status: "done",
        },
      ]);
      const [ended, answered] = ["tool.completed", "text.completed"].map((t) =>
        types(events).indexOf(t as never),
      );
      expect(ended).toBeLessThan(answered as number);
    }
    const p = new CodexParser({ threadId: T });
    const activity = (kind: string) =>
      n("item/completed", {
        turnId: "u1",
        item: { type: "subAgentActivity", id: `a-${kind}`, kind, agentThreadId: "thr-2" },
      });
    const frames = [turnStart(), reply(), activity("started"), activity("interacted")];
    expect(types(frames.flatMap((f) => p.push(f)))).toEqual(["turn.started", "tool.started"]);
    // It was still at work when the turn was stopped.
    expect(p.push(completed("u1", "interrupted"))[0]).toMatchObject({
      itemId: "a-started",
      status: "cancelled",
    });
  });

  // Codex was killed under a running command, then its thread resumed in a new process.
  // quirk: CODEX-001, CODEX-039, CODEX-068
  it("crash: the turn fails with Codex's last words, and the resumed thread replays nothing", () => {
    const [died = [], resumed = []] = replayed("crash");
    expect(types(died)).toEqual(["turn.started", "tool.started", "tool.completed", "turn.ended"]);
    expect(died[2]).toMatchObject({ status: "cancelled" });
    const end = died.at(-1) as EventOf<"turn.ended">;
    expect(end).toMatchObject({ status: "failed", cause: "processExited" });
    // The recorded log line is full of colour codes; the user reads this message.
    expect(end.error?.message).toMatch(
      /^Codex exited during the turn: \S+ ERROR rmcp::transport::worker: worker quit/,
    );
    expect(types(resumed)).toEqual(["turn.started", "text.completed", "usage", "turn.ended"]);
    expect(resumed[1]).toMatchObject({ text: "Back." });
  });

  // With a sandbox, Ask first's allowed command still ran in it and couldn't write outside the
  // checkout. The recording is what the adapter sends for Ask first today: Codex asked before the
  // edit in the project and before the command, and the allowed command made a file outside the
  // project (decisions/0009).
  // quirk: CODEX-060
  it("askfirst: Ask first asks before each change, and what's allowed works outside the project", () => {
    const sent = (method: string) => {
      const frame = recording("askfirst").frames.find(
        (f) => f.dir === "in" && (f.data as { method?: unknown }).method === method,
      );
      return (frame?.data as { params?: unknown } | undefined)?.params;
    };
    expect(modeSettings("ask")).toEqual({
      approvalPolicy: "untrusted",
      sandbox: "danger-full-access",
    });
    expect(PERMISSION_MODES.find((m) => m.id === "ask")?.enforcement).toBe("approvalOnly");
    expect(sent("thread/start")).toMatchObject(modeSettings("ask"));
    expect(sent("turn/start")).toMatchObject({
      approvalPolicy: "untrusted",
      sandboxPolicy: { type: "dangerFullAccess" },
    });

    const events = replayed("askfirst").flat();
    const asked = events.flatMap((e) =>
      e.type === "request.opened" && e.prompt.kind === "approval" ? [e.prompt.action] : [],
    );
    expect(asked).toEqual(["fileChange", "command"]);
    const command = events.find(
      (e): e is EventOf<"tool.started"> => e.type === "tool.started" && e.tool === "command",
    );
    expect(command?.command).toMatchObject({
      cwd: "C:\\work\\project",
      cmd: "New-Item -ItemType File -Path 'C:\\work\\outside\\from-codex.txt'",
    });
    expect(
      events.find((e) => e.type === "tool.completed" && e.itemId === command?.itemId),
    ).toMatchObject({ status: "done", exitCode: 0 });
  });
});

// Three threads, in Read only, Ask first and Edit files: the model files Mythra's report, then uses a
// tool of the user's own MCP server twice. In Ask first the user allows it for the thread; in Edit
// files they allow it once, then deny it.
describe("recorded MCP tools (codex-cli 0.177.1)", () => {
  const processes = processesOf(recording("mcptools"));
  const events = replayed("mcptools");
  const data = (f: RawFrame) =>
    f.data as { id: number; method?: string; params?: unknown; result?: unknown };
  const ended = (list: NormalizedEvent[], tool: string) =>
    list.flatMap((e) => {
      if (e.type !== "tool.started" || e.mcp?.tool !== tool) return [];
      const end = list.find((c) => c.type === "tool.completed" && c.itemId === e.itemId);
      return end?.type === "tool.completed" ? [end.status] : [];
    });

  // Codex refused them everywhere but in Full access, so an attempt on Codex never filed its report.
  // quirk: CODEX-069
  it("Mythra's own tools run at every access level, with no question", () => {
    const started = processes.flat().filter((f) => data(f).method === "thread/start");
    expect(started).toHaveLength(3);
    for (const f of started) {
      const { config } = data(f).params as { config: { mcp_servers: { mythra: { url: string } } } };
      const { mythra } = config.mcp_servers;
      // The recording is what the adapter sends today; if it isn't, record it again.
      expect({ mythra }).toEqual(
        mcpServersConfig([{ name: "mythra", url: mythra.url, headers: {} }]),
      );
    }
    expect(events.map((list) => ended(list, "mythra_report"))).toEqual([
      ["done"],
      ["done"],
      ["done"],
    ]);
  });

  // quirk: CODEX-070, CODEX-072
  it("a tool of the user's own asks first, and Codex takes each answer", () => {
    const asked = events.map((list) => list.filter((e) => e.type === "request.opened").length);
    // Read only never asks: Codex refuses the tool, which could change something. In Ask first Codex
    // asks again after "for this session", and the session gives it the same answer.
    expect(asked).toEqual([0, 2, 2]);
    expect(events.map((list) => ended(list, "add_note"))).toEqual([
      ["failed", "failed"],
      ["done", "done"],
      ["done", "failed"],
    ]);

    const method = "mcpServer/elicitation/request";
    const map = (p: unknown) =>
      mapServerRequest(1, 0, method, p as Record<string, unknown>, () => undefined);
    const [askFirst, editFiles] = processes.slice(1).map((frames) => {
      const params = frames.map(data).find((d) => d.method === method)?.params;
      // A form of the MCP server's own can't be shown, so it's still refused.
      expect(map({ ...(params as object), _meta: null })).toBeNull();
      return map(params);
    });
    for (const mapped of [askFirst, editFiles]) {
      expect(mapped?.opened).toMatchObject({
        prompt: {
          kind: "approval",
          action: "mcpTool",
          title: 'Allow the notes MCP server to run tool "add_note"?',
          detail: 'Input: {"text":"Done."}',
        },
        options: [{ kind: "allow" }, { kind: "allowSession" }, { kind: "deny" }],
      });
    }
    // In Edit files Codex remembers the answer itself.
    expect(askFirst?.pending.tool).toContain("add_note");
    expect(editFiles?.pending.tool).toBeUndefined();
    const answer = (optionId: string) =>
      askFirst && responseFor(askFirst.pending, { kind: "approval", optionId });
    const sent = processes.map((frames) =>
      frames.flatMap((f) => (f.dir === "in" && data(f).result ? [data(f).result] : [])),
    );
    const forThread = answer("acceptForSession");
    expect(sent).toEqual([[], [forThread, forThread], [answer("accept"), answer("decline")]]);
  });

  // Two threads in Read only. The model uses a tool of the user's own that says it only reads. The
  // second thread is a second opinion.
  // quirk: CODEX-071
  it("a tool that calls itself harmless runs unasked, and a second opinion doesn't have it", () => {
    const [thread = [], review = []] = replayed("readsonly");
    expect(types(thread)).not.toContain("request.opened");
    expect(ended(thread, "count_words")).toEqual(["done"]);
    expect(types(review).filter((t) => /^(tool|request)\./.test(t))).toEqual([]);
    const [asThread, asReview] = recording("readsonly")
      .frames.map(data)
      .filter((d) => d.method === "thread/start")
      .map((d) => (d.params as { config: unknown }).config);
    // The recording is what the adapter sends today; if it isn't, record it again.
    expect(asThread).not.toHaveProperty("mcp_servers");
    expect(asReview).toMatchObject(readingConfig(["words"]));
  });
});

describe("codex.md parser cases", () => {
  // Item shapes from the generated 0.177.1 bindings (ThreadItem, ImageGenerationItem).
  // quirk: CODEX-052
  it("maps imageView and imageGeneration items to image events", () => {
    const PNG =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const gen = (id: string, extra: Record<string, unknown>) => ({
      type: "imageGeneration",
      id,
      status: "completed",
      revisedPrompt: "a red pixel",
      failure: null,
      generationId: null,
      ...extra,
    });
    const done = (item: Record<string, unknown>) => n("item/completed", { turnId: "u1", item });
    const events = run([
      turnStart(),
      reply(),
      n("turn/started", { turn: { id: "u1" } }),
      n("item/started", { turnId: "u1", item: { type: "imageView", id: "iv", path: "shot.png" } }),
      done({ type: "imageView", id: "iv", path: "shot.png" }),
      done(gen("g1", { result: PNG })),
      done(gen("g2", { result: `data:image/webp;base64,${PNG}` })),
      done(gen("g3", { fileId: "file_1" })),
      done(
        gen("g4", {
          result: PNG,
          status: "failed",
          failure: { type: "usageLimitExceeded", limitId: "x", resetsAt: null },
        }),
      ),
      completed(),
    ]);
    expect(turnStreamProblems(events)).toEqual([]);
    expect(events.filter((e) => e.type === "image")).toEqual([
      { type: "image", itemId: "iv", source: "file", image: { kind: "path", path: "shot.png" } },
      {
        type: "image",
        itemId: "g1",
        source: "generated",
        image: { kind: "base64", data: PNG },
        toolItemId: "g1",
        caption: "a red pixel",
      },
      expect.objectContaining({
        itemId: "g2",
        image: { kind: "base64", data: PNG, mime: "image/webp" },
      }),
    ]);
  });

  // quirk: CODEX-002
  it("completion before the turn/start reply ends the turn once, with its text", () => {
    const events = run([
      turnStart(),
      n("turn/started", { turn: { id: "u1" } }),
      n("item/agentMessage/delta", { turnId: "u1", itemId: "m", delta: "hi" }),
      n("thread/status/changed", { status: { type: "idle" } }),
      completed(),
      reply(),
    ]);
    expect(types(events)).toEqual(["turn.started", "text.delta", "turn.ended"]);
    expect(events.at(-1)).toMatchObject({ status: "completed" });
  });

  // quirk: CODEX-014
  it("routes strictly by thread id; id-less notifications never reach the turn", () => {
    const events = run([
      turnStart(),
      reply(),
      n("item/agentMessage/delta", { turnId: "x", itemId: "o", delta: "other" }, "thr-2"),
      n("warning", { message: "background" }, null),
      n("item/agentMessage/delta", { turnId: "u1", itemId: "m", delta: "mine" }),
      completed(),
    ]);
    expect(events.filter((e) => e.type === "text.delta")).toEqual([
      { type: "text.delta", channel: "assistant", itemId: "m", delta: "mine" },
    ]);
  });

  // The recorded order (`usagelimit`) is `systemError`, `error`, `turn/completed`: its snapshot
  // keeps the reason. This one never completes. quirk: CODEX-015
  it("ignores unknown status types; a systemError with no completion still fails the turn", () => {
    const events = run([
      turnStart(),
      reply(),
      n("thread/status/changed", { status: { type: "somethingNew" } }),
      n("item/agentMessage/delta", { turnId: "u1", itemId: "m", delta: "kept" }),
      n("thread/status/changed", { status: { type: "systemError" } }),
    ]);
    expect(types(events)).toEqual(["turn.started", "text.delta", "turn.ended"]);
    expect(events.at(-1)).toMatchObject({ status: "failed", error: { kind: "crash" } });
  });

  // quirk: CODEX-018
  it("keeps an older turn's late usage off the current turn", () => {
    const usage = (turnId: string, input: number) =>
      n("thread/tokenUsage/updated", {
        turnId,
        tokenUsage: { total: { inputTokens: input, outputTokens: 1 }, last: {} },
      });
    const p = new CodexParser({ threadId: T });
    for (const f of [turnStart(), reply(), completed()]) p.parse(f);
    p.parse(turnStart(8));
    p.parse(reply(8, "u2"));
    const late = p.parse(usage("u1", 100));
    expect(late.turn).toEqual([]);
    expect(late.outside[0]).toMatchObject({
      type: "usage",
      usage: { inputTokens: 100, scope: "cumulative" },
    });
    expect(p.parse(usage("u2", 250)).turn[0]).toMatchObject({
      type: "usage",
      usage: { inputTokens: 250 },
    });
  });

  // quirk: CODEX-050
  it("reports cache reads apart from uncached input", () => {
    const p = new CodexParser({ threadId: T });
    for (const f of [turnStart(), reply()]) p.parse(f);
    const out = p.parse(
      n("thread/tokenUsage/updated", {
        turnId: "u1",
        tokenUsage: {
          total: { totalTokens: 1010, inputTokens: 1000, cachedInputTokens: 800, outputTokens: 10 },
          last: {},
        },
      }),
    );
    expect(out.turn[0]).toMatchObject({
      type: "usage",
      usage: { inputTokens: 200, cachedInputTokens: 800, outputTokens: 10 },
    });
  });

  // quirk: CODEX-019
  it("marks an id-less compaction once", () => {
    const compaction = n("item/completed", { turnId: "u1", item: { type: "contextCompaction" } });
    const events = run([turnStart(), reply(), compaction, compaction, completed()]);
    expect(events.filter((e) => e.type === "diagnostic")).toHaveLength(1);
  });

  // quirk: CODEX-036
  it("shows no assistant text for an empty item", () => {
    const events = run([
      turnStart(),
      reply(),
      n("item/started", { turnId: "u1", item: { type: "agentMessage", id: "m", text: "" } }),
      n("item/completed", { turnId: "u1", item: { type: "agentMessage", id: "m", text: "" } }),
      completed(),
    ]);
    expect(types(events)).toEqual(["turn.started", "turn.ended"]);
  });

  // quirk: CODEX-008
  it("refuses an unknown server request and surfaces it", () => {
    const p = new CodexParser({ threadId: T });
    p.parse(turnStart());
    const r = p.parse(out({ id: 3, method: "item/fooApproval/request", params: { threadId: T } }));
    expect(r.refuse).toEqual({ rawId: 3, method: "item/fooApproval/request" });
    expect(r.turn).toEqual([
      expect.objectContaining({ type: "request.unsupported", method: "item/fooApproval/request" }),
    ]);
  });

  // quirk: CODEX-009, CODEX-010
  it("withdraws a request Codex resolved, keyed by runtime instance", () => {
    const p = new CodexParser({ threadId: T, generation: 4 });
    p.parse(turnStart());
    const approval = {
      id: 0,
      method: "item/fileChange/requestApproval",
      params: { threadId: T, turnId: "u1", itemId: "f" },
    };
    expect(p.parse(out(approval)).turn[0]).toMatchObject({
      type: "request.opened",
      requestId: "r4-0",
    });
    expect(requestKey(5, 0)).not.toBe("r4-0");
    expect(p.parse(n("serverRequest/resolved", { requestId: 0 })).turn).toEqual([
      { type: "request.withdrawn", requestId: "r4-0", reason: "providerResolved" },
    ]);
    expect(p.requests.size).toBe(0);
  });

  // quirk: CODEX-013
  it("settles a running command when Codex unloads the thread", () => {
    const events = run([
      turnStart(),
      reply(),
      n("item/started", {
        turnId: "u1",
        item: { type: "commandExecution", id: "c", command: "sleep 9" },
      }),
      n("thread/closed", {}),
    ]);
    expect(types(events)).toEqual(["turn.started", "tool.started", "tool.completed", "turn.ended"]);
    expect(events[2]).toMatchObject({ status: "cancelled" });
  });

  // quirk: CODEX-025
  it("a refused turn/start is never-accepted, and config errors are named as the user's", () => {
    const events = run([
      turnStart(),
      out({
        id: 7,
        error: { code: -32600, message: "error loading config.toml: reserved provider id openai" },
      }),
    ]);
    expect(events).toEqual([
      expect.objectContaining({
        type: "turn.ended",
        status: "failed",
        notAccepted: true,
        error: expect.objectContaining({ message: expect.stringContaining("your config.toml") }),
      }),
    ]);
  });

  // quirk: CODEX-038
  it("never surfaces a thread preview", () => {
    const big = "x".repeat(1_000_000);
    const p = new CodexParser();
    p.parse(inn({ id: 1, method: "thread/start", params: {} }));
    const r = p.parse(out({ id: 1, result: { thread: { id: T, preview: big } } }));
    expect([...r.turn, ...r.outside]).toEqual([]);
    expect(p.threadId).toBe(T);
  });

  // The recorded Windows wrapper is pinned by the approval and interrupt fixtures above; these are
  // the other shapes POSIX quoting takes. quirk: CODEX-059
  it("shows a command as typed, not as Codex quotes it for a POSIX shell", () => {
    const ps = String.raw`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command 'Get-Item "a b"'`;
    expect(typedCommand(ps)).toBe('Get-Item "a b"');
    expect(typedCommand(`/bin/zsh -lc 'echo "it'"'"'s done"'`)).toBe(`echo "it's done"`);
    expect(typedCommand(String.raw`"C:\\tools\\my app.exe" --flag 'x y'`)).toBe(
      String.raw`"C:\tools\my app.exe" --flag "x y"`,
    );
    expect(typedCommand("echo 'unclosed")).toBe("echo 'unclosed");
  });

  // Delta shape from the generated 0.177.1 bindings (ReasoningSummaryTextDeltaNotification).
  // quirk: CODEX-058
  it("starts each reasoning summary part on its own paragraph while streaming", () => {
    const part = (summaryIndex: number, delta: string) =>
      n("item/reasoning/summaryTextDelta", { turnId: "u1", itemId: "r", delta, summaryIndex });
    const events = run([
      turnStart(),
      reply(),
      part(0, "**Reading the file**"),
      part(0, " first."),
      part(1, "**Planning the edit**"),
      n("item/completed", {
        turnId: "u1",
        item: {
          type: "reasoning",
          id: "r",
          summary: ["**Reading the file** first.", "**Planning the edit**"],
          content: [],
        },
      }),
      completed(),
    ]);
    const streamed = events.flatMap((e) => (e.type === "text.delta" ? [e.delta] : [])).join("");
    const done = events.find((e) => e.type === "text.completed");
    expect(streamed).toBe("**Reading the file** first.\n\n**Planning the edit**");
    expect(done).toMatchObject({ channel: "reasoning", text: streamed });
  });
});
