// Attached images reach Claude as base64 image blocks ahead of the text, through the real Agent SDK
// and stdin: the fake CLI answers with what the prompt it read carried. quirk: CLAUDE-064
import { TurnReader } from "@mythra/provider-kit";
import { describe, expect, it } from "vitest";
import { fakeClaudeAdapter, fakeOpenOptions } from "./fake/harness.ts";

// A 1×1 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("claude images", () => {
  it("sends attached images as base64 blocks before the text, and refuses them on a slash command", async () => {
    const s = await fakeClaudeAdapter().open(fakeOpenOptions("scenario:images"));
    try {
      expect(s.init.capabilities.images).toBe(true);
      const reader = new TurnReader(
        s.send({ text: "what is this?", images: [{ mime: "image/png", dataBase64: PNG }] }),
      );
      const done = await reader.waitFor("text.completed", 10_000);
      expect(done.text).toBe(`image:image/png:${PNG.length} | text:what is this?`);
      await reader.finish(10_000);
      expect(() =>
        s.send({ text: "/compact", images: [{ mime: "image/png", dataBase64: PNG }] }),
      ).toThrow(/slash command/);
    } finally {
      await s.close();
    }
  });
});
