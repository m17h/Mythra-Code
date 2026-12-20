// What the scripted fake can do beyond the contract scenarios, each guarding a known failure:
// fragmented output, completion before the start reply, a hung provider, garbage lines, unknown
// request kinds, native sub-agent activity, and refusals at open.
import { describe, expect, it } from "vitest";
import type { SessionEvent } from "../adapter.ts";
import { assistantText, TurnReader, turnStreamProblems } from "../contract/reader.ts";
import { createFakeAdapter } from "./adapter.ts";
import { fakeOpenOptions } from "./scenarios.ts";
import { type FakeScript, turn } from "./script.ts";

const open = (script: FakeScript, extra: Parameters<typeof fakeOpenOptions>[0] = {}) =>
  createFakeAdapter({ script, closeGraceMs: 300 }).open(fakeOpenOptions(extra));

async function runTurn(script: FakeScript) {
  const s = await open(script);
  try {
    const r = new TurnReader(s.send({ text: "go" }));
    const events = await r.finish(5_000);
    expect(turnStreamProblems(events)).toEqual([]);
    return events;
  } finally {
    await s.close();
  }
}

describe("fake provider", () => {
  // quirk: CODEX-016
  it("survives output fragmented one byte at a time, through multibyte characters", async () => {
    const text = "héllo 漢字 🚀";
    const events = await runTurn({ fragmentBytes: 1, turns: [turn().text(text, { chunk: 3 })] });
    expect(assistantText(events)).toBe(text);
  });

  // quirk: CODEX-002, CLAUDE-022
  it("accepts completion before the start reply and drops the late reply", async () => {
    const s = await open({ turns: [turn("manual").text("done early").end().startReply()] });
    try {
      const events = await new TurnReader(s.send({ text: "go" })).finish(5_000);
      expect(events.map((e) => e.type)).toEqual(["text.delta", "turn.ended"]);
      // The late start reply must not leak into the next turn either.
      const next = await new TurnReader(s.send({ text: "again" })).finish(5_000);
      expect(next.filter((e) => e.type === "turn.started")).toHaveLength(1);
      expect(next[next.length - 1]).toMatchObject({ type: "turn.ended", status: "completed" });
    } finally {
      await s.close();
    }
  });

  it("kills a provider that ignores interrupts and stdin EOF when the session closes", async () => {
    const seen: SessionEvent[] = [];
    const s = await open(
      { turns: [turn().text("thinking…").step({ op: "hang", ignoreEof: true })] },
      { onSessionEvent: (e) => seen.push(e) },
    );
    const r = new TurnReader(s.send({ text: "go" }));
    await r.waitFor("text.delta", 5_000);
    await s.interrupt();
    const started = Date.now();
    await s.close();
    expect(Date.now() - started).toBeLessThan(3_000);
    await r.finish(1_000);
    expect(r.terminal()).toMatchObject({ status: "interrupted", cause: "sessionClosed" });
    await expect.poll(() => seen.some((e) => e.type === "exited")).toBe(true);
  });

  // Seen in the Alpha 1 QA pass: "Checking before I run it.Understood, I won't push." Claude and
  // Codex start a new message after a tool call or a steer; the fake used one item for the turn.
  it("starts a new text item after a tool call and after a steer", async () => {
    const s = await open({
      turns: [
        turn()
          .text("Checking ")
          .text("first.")
          .tool("t1", "command", "Run tests")
          .toolEnd("t1")
          .text("Before I run it.")
          .step({ op: "waitSteer" })
          .text("Understood, I won't push."),
      ],
    });
    try {
      const r = new TurnReader(s.send({ text: "go" }));
      await r.waitFor("tool.completed", 5_000);
      expect(await s.steer?.({ text: "don't push" })).toMatchObject({ accepted: true });
      const events = await r.finish(5_000);
      const ids = new Map<string, string>();
      for (const e of events) {
        if (e.type === "text.delta") ids.set(e.itemId, (ids.get(e.itemId) ?? "") + e.delta);
      }
      expect([...ids.values()]).toEqual([
        "Checking first.",
        "Before I run it.",
        "Understood, I won't push.",
      ]);
    } finally {
      await s.close();
    }
  });

  // Seen in the Alpha 1 QA pass: Stop after a steer waited out T_stopGrace ("stopped by force"),
  // because the steer's wake-up dropped the sleeping step's waiter.
  it("still hears a Stop after a steer woke the turn", async () => {
    const s = await open({ turns: [turn().text("Working on it.").sleep(60_000)] });
    try {
      const r = new TurnReader(s.send({ text: "go" }));
      await r.waitFor("text.delta", 5_000);
      expect(await s.steer?.({ text: "and the docs" })).toMatchObject({ accepted: true });
      await s.interrupt();
      await r.finish(2_000);
      expect(r.terminal()).toMatchObject({ status: "interrupted" });
    } finally {
      await s.close();
    }
  });

  it("reports a garbage line as a diagnostic and keeps going", async () => {
    const events = await runTurn({
      turns: [turn().step({ op: "garbage", line: "Warning: something odd" }).text("fine")],
    });
    expect(events).toContainEqual({
      type: "diagnostic",
      level: "warn",
      message: "non-JSON line: Warning: something odd",
    });
    expect(events[events.length - 1]).toMatchObject({ status: "completed" });
  });

  // quirk: CODEX-008
  it("denies a request of an unknown kind instead of leaving it open", async () => {
    const events = await runTurn({
      turns: [turn().step({ op: "unknownRequest", id: "u1", method: "item/mystery/requestThing" })],
    });
    expect(events).toContainEqual({
      type: "request.unsupported",
      requestId: "u1",
      method: "item/mystery/requestThing",
    });
    const answer = events.find(
      (e) => e.type === "diagnostic" && e.message.startsWith("answered u1"),
    );
    expect(answer).toMatchObject({ message: expect.stringContaining('"decision":"deny"') });
  });

  it("carries native sub-agent activity nested under its subagent tool", async () => {
    const events = await runTurn({
      turns: [
        turn()
          .tool("agent-1", "subagent", "Review the diff", {
            subagent: { description: "Review the diff", agentType: "reviewer" },
          })
          .tool("cmd-9", "command", "git diff", { parentId: "agent-1", cmd: "git diff" })
          .step({ op: "toolOutput", id: "cmd-9", output: "+ added line\n" })
          .toolEnd("cmd-9")
          .toolEnd("agent-1"),
      ],
    });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "tool.started", itemId: "cmd-9", parentItemId: "agent-1" }),
    );
  });

  it("refuses at open, before any content, when billing is ambiguous or the provider dies", async () => {
    await expect(
      open({ session: { openError: "billingAmbiguous" }, turns: [] }),
    ).rejects.toMatchObject({
      code: "billingAmbiguous",
    });
    await expect(open({ session: { openError: "crash" }, turns: [] })).rejects.toMatchObject({
      code: "closed",
      message: expect.stringContaining("crashed at startup"),
    });
    const lost = createFakeAdapter({ script: { session: { resumable: false }, turns: [] } });
    await expect(lost.resume("gone-1", fakeOpenOptions())).rejects.toMatchObject({
      code: "resumeFailed",
    });
  });
});
