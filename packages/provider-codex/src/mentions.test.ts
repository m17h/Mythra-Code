// A file mentioned in a message reaches Codex as `@path` in the one text input, which the model reads
// and opens itself. The generated 0.177.1 `UserInput` has a `mention` item, but it names an app or a
// plugin (`app://…`, `plugin://…`), so a file is never sent as one.
// quirk: CODEX-061
import { readFileSync } from "node:fs";
import { TurnReader } from "@mythra/provider-kit";
import { afterAll, describe, expect, it } from "vitest";
import { userInput } from "./config.ts";
import type { UserInput } from "./generated/v2/UserInput.ts";
import { FakeCodex, fakeOpenOptions, started } from "./testing/fake-script.ts";

const fake = new FakeCodex();
afterAll(() => fake.cleanup());

describe("codex file mentions", () => {
  it("sends the mentions as typed, in the text input, with no mention item", async () => {
    const logPath = fake.path("mentions.log");
    const a = fake.adapter({
      logPath,
      turns: [{ id: "t1", steps: [{ reply: true }, started("t1"), { complete: "completed" }] }],
    });
    const s = await a.open(fakeOpenOptions());
    const text = 'Compare @src/app.ts with @"notes dir/plan.md"';
    await new TurnReader(s.send({ text })).finish(5_000);
    await s.close();
    const line = readFileSync(logPath, "utf8")
      .split("\n")
      .find((l) => l.startsWith("turn/start "));
    const input = JSON.parse(line?.slice("turn/start ".length) ?? "{}").input as UserInput[];
    expect(input).toEqual([{ type: "text", text, text_elements: [] }]);
  });

  it("sends feedback in the same text input, each passage quoted ahead of what the user wrote", () => {
    const feedback = [{ text: "Tests pass.\n\nAll 7." }, { text: "Two files." }];
    expect(userInput({ text: "No, one failed.", feedback })).toEqual([
      {
        type: "text",
        text:
          "Feedback on these 2 parts of your earlier replies:\n\nPart 1:\n\n> Tests pass.\n>\n> All 7." +
          "\n\nPart 2:\n\n> Two files.\n\nNo, one failed.",
        text_elements: [],
      },
    ]);
  });
});
