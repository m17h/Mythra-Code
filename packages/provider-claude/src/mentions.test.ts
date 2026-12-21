// A file mentioned in a message reaches Claude as `@path` in the text, and Claude Code reads it into
// the turn itself; Mythra sends the text as typed and doesn't mark it composed, which would turn
// the reading off.
// quirk: CLAUDE-075
import { join } from "node:path";
import { readFixture, replayFixture, TurnReader } from "@mythra/provider-kit";
import { describe, expect, it } from "vitest";
import { FIXTURE_DIR, fakeClaudeAdapter, fakeOpenOptions } from "./fake/harness.ts";
import { ClaudeParser } from "./parser.ts";

describe("claude file mentions", () => {
  it("sends the mentions as typed, in a message Claude Code still expands", async () => {
    const s = await fakeClaudeAdapter().open(fakeOpenOptions("scenario:mentions"));
    try {
      const text = 'Compare @src/app.ts with @"notes dir/plan.md"';
      const reader = new TurnReader(s.send({ text }));
      expect((await reader.waitFor("text.completed", 10_000)).text).toBe(`text:${text}`);
      await reader.finish(10_000);
    } finally {
      await s.close();
    }
  });

  it("recorded: Claude Code read both mentioned files in, so the answer needed no tool", () => {
    const fixture = readFixture(join(FIXTURE_DIR, "mention.jsonl"));
    const sent = fixture.frames.find((f) => f.dir === "in")?.data as Record<string, unknown>;
    expect(sent.message).toMatchObject({ content: expect.stringContaining('@"notes dir/') });
    expect(sent.client_composed).toBeUndefined();
    const events = replayFixture(fixture, new ClaudeParser());
    expect(events.filter((e) => e.type.startsWith("tool."))).toEqual([]);
    const answer = events.flatMap((e) => (e.type === "text.completed" ? [e.text] : [])).join("\n");
    expect(answer).toContain("PLUM-4821");
    expect(answer).toContain("FIG-7730");
  });
});
