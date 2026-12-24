// The Claude parser: the recorded fixtures replay to pinned events, and the turn-boundary quirks
// hold on synthetic frames in the CLI's live wire shapes.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  type NormalizedEvent,
  type RawFrame,
  readFixture,
  replayFixture,
  replayFrames,
  turnStreamProblems,
} from "@mythra/provider-kit";
import { describe, expect, it } from "vitest";
import { lifecycle, result, say, toolResult, toolUse, user } from "./fake/frames.ts";
import { FIXTURE_DIR } from "./fake/harness.ts";
import { ClaudeParser } from "./parser.ts";

const P = "00000000-0000-4000-8000-0000000000a1";
const S = "00000000-0000-4000-8000-0000000000a2";
const out = (data: Record<string, unknown>): RawFrame => ({ t: 0, dir: "out", data });
const types = (events: NormalizedEvent[]) => events.map((e) => e.type);
const ended = (events: NormalizedEvent[]) => events.find((e) => e.type === "turn.ended");
const begin = [user(P), lifecycle(P, "queued"), lifecycle(P, "started")];

describe("recorded fixtures", () => {
  // One turn each. The two of sub-agents hold two, and have a test of their own below.
  const one = (f: string) => f.endsWith(".jsonl") && !f.startsWith("subagents-");
  for (const file of readdirSync(FIXTURE_DIR).filter(one)) {
    it(`${file} replays to the pinned events`, () => {
      const events = replayFixture(readFixture(join(FIXTURE_DIR, file)), new ClaudeParser());
      expect(turnStreamProblems(events)).toEqual([]);
      expect(events).toMatchSnapshot();
    });
  }
});

describe("turn boundaries", () => {
  it("holds a result while a steer is unanswered, then ends (CLAUDE-010)", () => {
    const p = new ClaudeParser();
    const first = replayFrames([...begin, user(S), lifecycle(S, "queued"), result([P])], {
      push: (f) => p.push(f),
      end: () => [],
    });
    expect(ended(first)).toBeUndefined();
    const rest = [
      lifecycle(P, "completed"),
      lifecycle(S, "started"),
      result([S]),
      lifecycle(S, "completed"),
    ];
    const events = rest.flatMap((f) => p.push(f));
    expect(types(events)).toContain("steer.accepted");
    expect(ended(events)).toEqual({ type: "turn.ended", status: "completed" });
  });

  it("holds a result while a background agent runs (CLAUDE-010, CLAUDE-037)", () => {
    const p = new ClaudeParser();
    const agents = (tasks: unknown[]) =>
      out({ type: "system", subtype: "background_tasks_changed", tasks });
    const frames = [
      ...begin,
      agents([
        { task_id: "a1", task_type: "local_agent" },
        { task_id: "sh", task_type: "local_bash" },
      ]),
      result([P]),
      lifecycle(P, "completed"),
    ];
    expect(ended(frames.flatMap((f) => p.push(f)))).toBeUndefined();
    // The parent resumes when the agent reports back; its wake result names no command.
    const done = out({
      type: "system",
      subtype: "task_notification",
      task_id: "a1",
      status: "completed",
    });
    expect(ended(p.push(done))).toBeUndefined();
    expect(
      ended([...say("msg_wake", "All done."), result([])].flatMap((f) => p.push(f)))?.status,
    ).toBe("completed");
  });

  // A command that runs without a word for longer than the quiet spell ended the run under itself.
  it("isn't quiet while Claude works on after a held result (CLAUDE-010)", () => {
    const status = (s: string | null) => out({ type: "system", subtype: "status", status: s });
    const agents = (tasks: unknown[]) =>
      out({ type: "system", subtype: "background_tasks_changed", tasks });
    const held = {
      agent: [
        agents([{ task_id: "a1", task_type: "local_agent" }]),
        result([P]),
        lifecycle(P, "completed"),
        agents([]),
      ],
      steer: [
        user(S),
        lifecycle(S, "queued"),
        result([P]),
        lifecycle(P, "completed"),
        lifecycle(S, "started"),
      ],
    };
    for (const [why, frames] of Object.entries(held)) {
      const p = new ClaudeParser();
      const push = (list: RawFrame[]) => list.flatMap((f) => p.push(f));
      expect(ended(push([...begin, ...frames])), why).toBeUndefined();
      expect(p.holdingResult, why).toBe(true);
      push([status("requesting")]);
      expect(p.holdingResult, why).toBe(false);
      push([toolUse("toolu_slow", "Bash", { command: "pnpm test" })]);
      // Another status doesn't end the command.
      push([status(null)]);
      expect(p.holdingResult, why).toBe(false);
      expect(p.settle(), why).toEqual([]);
      push([toolResult("toolu_slow", "ok"), ...say("msg_after", "Done.")]);
      const end = push([result(why === "steer" ? [S] : []), lifecycle(S, "completed")]);
      expect(ended(end), why).toEqual({ type: "turn.ended", status: "completed" });
    }
  });

  it("lets a Stop during that work end as interrupted, at Claude's own result (CLAUDE-014)", () => {
    const p = new ClaudeParser();
    const push = (list: RawFrame[]) => list.flatMap((f) => p.push(f));
    const agents = (tasks: unknown[]) =>
      out({ type: "system", subtype: "background_tasks_changed", tasks });
    push([...begin, agents([{ task_id: "a1", task_type: "local_agent" }]), result([P])]);
    push([lifecycle(P, "completed"), agents([]), toolUse("toolu_slow", "Bash", { command: "x" })]);
    const interrupt = { type: "control_request", request: { subtype: "interrupt" } };
    expect(push([{ t: 0, dir: "in", data: interrupt }])).toEqual([]);
    const aborted = { subtype: "error_during_execution", is_error: true };
    expect(ended(push([result([], aborted)]))?.status).toBe("interrupted");
  });

  it("still settles when the work after a held result ends without one (CLAUDE-017)", () => {
    const p = new ClaudeParser();
    const agents = (tasks: unknown[]) =>
      out({ type: "system", subtype: "background_tasks_changed", tasks });
    const event = { type: "message_delta", delta: { stop_reason: "end_turn" } };
    for (const f of [
      ...[...begin, agents([{ task_id: "a1", task_type: "local_agent" }]), result([P])],
      ...[lifecycle(P, "completed"), agents([]), ...say("msg_wake", "All done.")],
      out({ type: "stream_event", event, parent_tool_use_id: null }),
    ])
      p.push(f);
    expect(ended(p.settle())).toEqual({ type: "turn.ended", status: "completed" });
  });

  it("ignores a result that names no command of ours (CLAUDE-018, CLAUDE-020)", () => {
    const p = new ClaudeParser();
    const events = [user(P), lifecycle(P, "queued"), result(["someone-else"]), result([])].flatMap(
      (f) => p.push(f),
    );
    expect(ended(events)).toBeUndefined();
  });

  it("ends as interrupted when Stop lands before the prompt starts (CLAUDE-014)", () => {
    const p = new ClaudeParser();
    const stop: RawFrame = {
      t: 0,
      dir: "in",
      data: { type: "control_request", request: { subtype: "interrupt" } },
    };
    const events = [user(P), lifecycle(P, "queued"), stop, lifecycle(P, "cancelled")].flatMap((f) =>
      p.push(f),
    );
    expect(ended(events)).toEqual({ type: "turn.ended", status: "interrupted" });
  });

  it("treats assistant rate_limit as a warning, then classifies the failure (CLAUDE-046, CLAUDE-023)", () => {
    const p = new ClaudeParser();
    const events = [
      ...begin,
      out({
        type: "assistant",
        error: "rate_limit",
        message: { id: "m", content: [{ type: "text", text: "limit" }] },
      }),
      result([P], {
        subtype: "error_during_execution",
        is_error: true,
        result: undefined,
        errors: ["Usage limit reached"],
      }),
      lifecycle(P, "completed"),
    ].flatMap((f) => p.push(f));
    expect(events.filter((e) => e.type === "turn.ended")).toHaveLength(1);
    expect(ended(events)).toMatchObject({
      status: "failed",
      error: { kind: "usageLimit", message: "Usage limit reached" },
    });
  });

  it("keeps a native child's text out of the root answer (CLAUDE-036)", () => {
    const p = new ClaudeParser();
    const child = out({
      type: "assistant",
      parent_tool_use_id: "toolu_task",
      message: { id: "child", content: [{ type: "text", text: "child words" }] },
    });
    const events = [...begin, ...say("msg_root", "root words"), child].flatMap((f) => p.push(f));
    const root = events
      .filter((e) => e.type === "text.completed")
      .map((e) => (e.type === "text.completed" ? e.text : ""));
    expect(root).toEqual(["root words"]);
  });

  // quirk: CLAUDE-071
  it("maps images in a root tool result to image events, never a native child's", () => {
    const PNG =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const p = new ClaudeParser();
    const call = (
      id: string,
      name: string,
      input: Record<string, unknown>,
      parent: string | null,
    ) =>
      out({
        type: "assistant",
        parent_tool_use_id: parent,
        message: { id: `msg_${id}`, content: [{ type: "tool_use", id, name, input }] },
      });
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } };
    const result = (id: string, content: unknown, parent: string | null) =>
      out({
        type: "user",
        parent_tool_use_id: parent,
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
      });
    const frames = [
      ...begin,
      call("toolu_read", "Read", { file_path: "C:\\work\\shot.png" }, null),
      result("toolu_read", [image], null),
      call("toolu_shot", "mcp__playwright__browser_take_screenshot", {}, null),
      result("toolu_shot", [{ type: "text", text: "Took a screenshot" }, image], null),
      call("toolu_task", "Task", { description: "look around", prompt: "x" }, null),
      call("toolu_child", "Read", { file_path: "c.png" }, "toolu_task"),
      result("toolu_child", [image], "toolu_task"),
    ];
    const images = frames.flatMap((f) => p.push(f)).filter((e) => e.type === "image");
    expect(images).toEqual([
      {
        type: "image",
        itemId: "toolu_read:image:0",
        source: "toolResult",
        image: { kind: "base64", data: PNG, mime: "image/png" },
        toolItemId: "toolu_read",
        alt: "Read C:\\work\\shot.png",
      },
      expect.objectContaining({ itemId: "toolu_shot:image:1", source: "screenshot" }),
    ]);
  });

  // A skill that forks can't be turned off, and nothing said that one ran.
  it("gives each agent the CLI starts itself one row, from its start to its end (CLAUDE-082)", () => {
    const rows = (name: string) => {
      const p = new ClaudeParser();
      const fixture = readFixture(join(FIXTURE_DIR, `${name}.jsonl`));
      const out: string[] = [];
      const names = new Map<string, string>();
      for (const e of fixture.frames.flatMap((f) => p.push(f))) {
        if (e.type === "tool.started" && e.tool === "subagent") names.set(e.itemId, e.title);
        const row = "itemId" in e ? names.get(e.itemId) : undefined;
        if (row && e.type === "tool.started") out.push(`${row} started`);
        if (row && e.type === "tool.completed") out.push(`${row} ${e.status}`);
      }
      return out;
    };
    // Called as a tool, then typed as a slash command. The refused `Agent` call has no agent.
    expect(rows("subagents-off")).toEqual([
      ...["/forked started", "/forked done"],
      ...["/forked started", "/forked done"],
    ]);
    expect(rows("subagents-on")).toEqual([
      ...["Count the files started", "Count files started", "/forked started"],
      ...["Count the files done", "/forked done", "Count files done"],
      ...["/forked started", "/forked done"],
    ]);
  });

  it("knows what outlives a run: tasks until they end, a wake-up for good (CLAUDE-037, CLAUDE-090)", () => {
    const p = new ClaudeParser();
    const { frames } = readFixture(join(FIXTURE_DIR, "subagents-on.jsonl"));
    const levels = frames.map((f) => {
      p.push(f);
      return p.background.any;
    });
    expect(levels.filter((x, i) => x !== levels[i - 1])).toEqual([false, true, false]);
    const tasks = (list: unknown[]) =>
      p.push(out({ type: "system", subtype: "background_tasks_changed", tasks: list }));
    // Between runs too; what Claude Code watches for itself isn't work.
    tasks([{ task_id: "w", task_type: "local_bash", ambient: true }]);
    expect(p.background.any).toBe(false);
    tasks([{ task_id: "sh", task_type: "local_bash" }]);
    expect(p.background.any).toBe(true);
    tasks([]);
    const content = [{ type: "tool_use", id: "t", name: "ScheduleWakeup", input: {} }];
    p.push(out({ type: "assistant", message: { content } }));
    expect(p.background.any).toBe(true);
  });

  it("settles a run whose result never came, only after the quiet spell (CLAUDE-017)", () => {
    const p = new ClaudeParser();
    const events = [...begin, ...say("msg_x", "Done."), lifecycle(P, "completed")].flatMap((f) =>
      p.push(f),
    );
    expect(ended(events)).toBeUndefined();
    expect(p.holdingResult).toBe(true);
    expect(ended(p.settle())).toEqual({ type: "turn.ended", status: "completed" });
  });

  it("surfaces work started between runs once, outside any turn (CLAUDE-019)", () => {
    const p = new ClaudeParser();
    const events = [lifecycle("wake", "started"), ...say("msg_idle", "hi")].flatMap(
      (f) => p.parse(f).outside,
    );
    expect(types(events)).toEqual(["diagnostic"]);
  });
});
