// Replay of the Cursor fixtures (pinned by snapshot) and the parser cases from
// docs/providers/cursor.md. The parser is the code the live session runs.
import { join } from "node:path";
import {
  assistantText,
  type EventOf,
  type NormalizedEvent,
  type RawFrame,
  readFixture,
  replayFixture,
  replayFrames,
  turnStreamProblems,
} from "@mythra/provider-kit";
import { describe, expect, it } from "vitest";
import { CursorParser, type ParserOptions, turnErrorKind } from "./parser.ts";
import { FIXTURES_DIR } from "./testing/fake-script.ts";

const S = "6f0d3b52-8c1e-4b7a-9e2d-41c5a7f08b93";
const inn = (data: Record<string, unknown>): RawFrame => ({
  t: 0,
  dir: "in",
  data: { jsonrpc: "2.0", ...data },
});
const out = (data: Record<string, unknown>): RawFrame => ({
  t: 0,
  dir: "out",
  data: { jsonrpc: "2.0", ...data },
});
const prompt = (id = 5) =>
  inn({ id, method: "session/prompt", params: { sessionId: S, prompt: [] } });
const reply = (id = 5, stopReason = "end_turn") => out({ id, result: { stopReason } });
const update = (u: Record<string, unknown>) =>
  out({ method: "session/update", params: { sessionId: S, update: u } });
const say = (text: string) =>
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const think = (text: string) =>
  update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text } });
const tool = (toolCallId: string, extra: Record<string, unknown> = {}) =>
  update({
    sessionUpdate: "tool_call",
    toolCallId,
    title: "`ls`",
    kind: "execute",
    status: "pending",
    rawInput: { command: "ls" },
    ...extra,
  });
const toolDone = (toolCallId: string, rawOutput: unknown) =>
  update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", rawOutput });
const permission = (id: number, toolCall: Record<string, unknown>) =>
  out({
    id,
    method: "session/request_permission",
    params: {
      sessionId: S,
      toolCall: { status: "pending", ...toolCall },
      options: [
        { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
        { optionId: "allow-always", name: "Allow always", kind: "allow_always" },
        { optionId: "reject-once", name: "Reject", kind: "reject_once" },
      ],
    },
  });
const types = (events: NormalizedEvent[]) => events.map((e) => e.type);
const run = (frames: RawFrame[], o: ParserOptions = {}) =>
  replayFrames(frames, new CursorParser(o));
const fixture = (name: string) => readFixture(join(FIXTURES_DIR, `${name}.jsonl`));
const ended = (events: NormalizedEvent[]) => events.at(-1) as EventOf<"turn.ended">;

describe("fixtures (cursor-agent 2026.08.11)", () => {
  for (const name of ["plain", "approval", "interrupt", "usage-limit", "load-replay"]) {
    it(`${name} replays to the pinned events`, () => {
      const events = replayFixture(fixture(name), new CursorParser({ cwd: "~\\work\\demo" }));
      expect(turnStreamProblems(events)).toEqual([]);
      expect(events).toMatchSnapshot();
    });
  }

  // The real recording: a signed-out CLI answers the catalog with "Authentication required".
  it("signed-out (recorded) is a handshake with no turn in it", () => {
    expect(replayFixture(fixture("signed-out"), new CursorParser())).toEqual([]);
  });
});

describe("turn errors arrive as assistant text", () => {
  // quirk: CURSOR-005
  it.each([
    ["\n\nPlease sign in to continue", "auth"],
    ["\n\nError: [unauthenticated] Backend rejected authentication", "auth"],
    ["\n\nUpgrade your plan to continue", "usageLimit"],
    ["\n\nAdd a payment method to continue", "usageLimit"],
    ["\n\nCheck your settings to continue", "unknown"],
    ["\n\nError: RetriableError: upstream reset", "unknown"],
    ["Upgrade your plan to continue", null],
    ["Hello", null],
  ] as const)("%j is %s", (text, kind) => {
    expect(turnErrorKind(text)).toBe(kind);
  });

  it("the last word fails the turn and isn't shown as a reply", () => {
    const events = replayFixture(fixture("usage-limit"), new CursorParser());
    expect(ended(events)).toMatchObject({
      status: "failed",
      error: { kind: "usageLimit", message: "Upgrade your plan to continue" },
    });
    expect(assistantText(events)).toBe("");
  });

  it("text that only looked like an error is shown once more follows", () => {
    const events = run([
      prompt(),
      say("\n\nError: RetriableError: upstream reset"),
      say(" Retrying worked."),
      reply(),
    ]);
    expect(ended(events).status).toBe("completed");
    expect(assistantText(events)).toBe(
      "\n\nError: RetriableError: upstream reset Retrying worked.",
    );
  });
});

// quirk: CURSOR-028
it.each(["refusal", "max_tokens", "max_turn_requests"])(
  "an answer cut short by %s isn't completed",
  (stop) => {
    const events = run([prompt(), say("Half an ans"), reply(5, stop)]);
    expect(ended(events)).toMatchObject({ status: "failed", error: { kind: "unknown" } });
    expect(assistantText(events)).toBe("Half an ans");
  },
);

describe("what isn't part of a turn", () => {
  it("drops the history session/load replays", () => {
    // quirk: CURSOR-010
    const events = replayFixture(fixture("load-replay"), new CursorParser());
    expect(assistantText(events)).toBe("You're on main.");
    expect(events.some((e) => e.type === "tool.started")).toBe(false);
  });

  it("drops updates after the prompt's reply and refuses requests outside a turn", () => {
    // quirk: CURSOR-020
    const p = new CursorParser();
    for (const f of [prompt(), say("Done."), reply()]) p.push(f);
    expect(p.push(say(" (late)"))).toEqual([]);
    expect(
      p.parse(permission(3, { toolCallId: "t1", title: "`rm -rf x`", kind: "execute" })),
    ).toEqual({
      turn: [],
      outside: [],
      refuse: { id: 3, method: "session/request_permission" },
    });
  });

  it("refuses an unknown agent request inside a turn and says so", () => {
    // quirk: CURSOR-019
    const p = new CursorParser();
    p.push(prompt());
    const r = p.parse(
      out({ id: 9, method: "fs/read_text_file", params: { sessionId: S, path: "C:\\x" } }),
    );
    expect(r.refuse).toEqual({ id: 9, method: "fs/read_text_file" });
    expect(types(r.turn)).toEqual(["turn.started", "request.unsupported"]);
  });
});

describe("turn content", () => {
  it("starts a new message after a tool or a change of channel", () => {
    // quirk: CURSOR-011
    const events = run([
      prompt(),
      think("Plan."),
      say("First."),
      tool("t1"),
      say("Second."),
      reply(),
    ]);
    const ids = events.flatMap((e) =>
      e.type === "text.delta" ? [`${e.channel}:${e.itemId}`] : [],
    );
    expect(ids).toEqual(["reasoning:think-1", "assistant:msg-2", "assistant:msg-3"]);
  });

  it("reads a failed tool from its output, since Cursor says completed either way", () => {
    // quirk: CURSOR-022
    const events = run([
      prompt(),
      tool("t1"),
      toolDone("t1", { exitCode: 2, stdout: "", stderr: "no such file" }),
      tool("t2", { title: "Read `a.ts`", kind: "read", rawInput: { path: "a.ts" } }),
      toolDone("t2", { error: "File not found" }),
      tool("t3"),
      toolDone("t3", { exitCode: 0, stdout: "a.ts\n", stderr: "" }),
      reply(),
    ]);
    const completed = events.filter(
      (e): e is EventOf<"tool.completed"> => e.type === "tool.completed",
    );
    expect(completed.map((e) => [e.itemId, e.status, e.exitCode])).toEqual([
      ["t1", "failed", 2],
      ["t2", "failed", undefined],
      ["t3", "done", 0],
    ]);
  });

  it("ends calls still open as cancelled when Cursor exits mid-turn", () => {
    const events = run([prompt(), tool("t1"), say("Running…")]);
    expect(events.at(-2)).toEqual({ type: "tool.completed", itemId: "t1", status: "cancelled" });
    expect(ended(events)).toMatchObject({
      status: "failed",
      error: { kind: "crash" },
      cause: "processExited",
    });
  });
});

describe("sub-agents Cursor starts itself", () => {
  it("gives each one row, from its start to its end, and no refusals", () => {
    // quirk: CURSOR-025, CURSOR-026
    const events = replayFixture(fixture("native-task"), new CursorParser());
    expect(turnStreamProblems(events)).toEqual([]);
    const rows = events.filter((e) => e.type.startsWith("tool.") || e.type === "text.delta");
    expect(rows).toMatchObject([
      {
        type: "tool.started",
        itemId: "call_task_1",
        tool: "subagent",
        title: "List the commands",
        subagent: { description: "List the commands", agentType: "explore" },
      },
      { type: "tool.completed", itemId: "call_task_1", status: "done" },
      // Cursor announced it before it had a name, and it goes on after its call returned.
      { type: "tool.started", itemId: "call_task_2", tool: "subagent", title: "Cursor sub-agent" },
      { type: "tool.started", itemId: "call_task_3", subagent: { agentType: "linkcheck" } },
      { type: "tool.completed", itemId: "call_task_3", status: "failed" },
      { type: "text.delta" },
      { type: "tool.completed", itemId: "call_task_2", status: "done" },
    ]);
    expect(types(events)).not.toContain("request.unsupported");
  });

  it("counts one in the background as at work for as long as Cursor runs (CURSOR-029)", () => {
    const p = new CursorParser();
    const { frames } = fixture("native-task");
    const at = frames.findIndex((f) => JSON.stringify(f.data).includes('"isBackground":true'));
    for (const f of frames.slice(0, at)) p.push(f);
    expect(p.backgroundWork).toBe(false);
    for (const f of frames.slice(at)) p.push(f);
    expect([p.turnOpen, p.backgroundWork]).toEqual([false, true]);
  });

  it("stops one in the background with the turn", () => {
    const frames = fixture("native-task").frames.slice(0, -2);
    const events = replayFrames([...frames, reply(5, "cancelled")], new CursorParser());
    expect(events.at(-2)).toEqual({
      type: "tool.completed",
      itemId: "call_task_2",
      status: "cancelled",
    });
  });
});

describe("permission requests", () => {
  it("a shell command asks with Mythra's options; ids differ per process", () => {
    const frames = [
      prompt(),
      permission(0, { toolCallId: "c1", title: "`git push --force`", kind: "execute" }),
    ];
    const [, opened] = run(frames, { cwd: "C:\\work\\demo", requestPrefix: "r7" });
    expect(opened).toEqual({
      type: "request.opened",
      requestId: "r7-0",
      prompt: {
        kind: "approval",
        action: "command",
        title: "Run git push --force?",
        command: "git push --force",
        cwd: "C:\\work\\demo",
      },
      options: [
        { id: "allow-once", label: "Allow once", kind: "allow" },
        // "Allow always" writes Mythra's settings copy, which the next start replaces.
        // quirk: CURSOR-008
        { id: "allow-always", label: "Allow for this session", kind: "allowSession" },
        { id: "reject-once", label: "Deny", kind: "deny" },
      ],
    });
  });

  it("tells an edit outside the session's folder and MCP tools apart; Mythra's own are marked", () => {
    const p = new CursorParser({ cwd: "C:\\work\\demo", mythraServers: ["mythra"] });
    p.push(prompt());
    const edit = p.push(
      permission(1, {
        toolCallId: "e1",
        title: "Edit `C:\\other\\x.ts`",
        kind: "edit",
        content: [{ type: "diff", path: "C:\\other\\x.ts", oldText: "a", newText: "b" }],
      }),
    );
    p.push(
      update({
        sessionUpdate: "tool_call",
        toolCallId: "m1",
        title: "mythra: delegate",
        kind: "other",
        status: "pending",
        rawInput: { providerIdentifier: "mythra", toolName: "delegate", args: {} },
      }),
    );
    const mine = p.push(
      permission(2, { toolCallId: "m1", title: "mythra: delegate", kind: "other" }),
    );
    const theirs = p.push(
      permission(3, { toolCallId: "g1", title: "github: create_issue", kind: "other" }),
    );
    const action = (es: NormalizedEvent[]) =>
      (es.find((e) => e.type === "request.opened") as EventOf<"request.opened">).prompt;
    // Titles reach the card as plain text, without Cursor's Markdown code spans.
    expect(action(edit)).toMatchObject({
      action: "outsideCheckout",
      title: "Edit C:\\other\\x.ts",
      paths: ["C:\\other\\x.ts"],
    });
    expect(action(mine)).toMatchObject({ action: "mcpTool" });
    expect(action(theirs)).toMatchObject({ action: "mcpTool" });
    // quirk: CURSOR-021
    expect(p.requests.get("r1-2")?.mythra).toBe(true);
    expect(p.requests.get("r1-3")?.mythra).toBe(false);
  });
});
