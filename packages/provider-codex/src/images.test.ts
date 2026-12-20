// Attached images reach Codex as `image` inputs with a data: URL, ahead of the text, in the shape of
// the generated 0.177.1 `UserInput` binding; a model that takes no images refuses them before
// anything is written. quirk: CODEX-053
import { readFileSync } from "node:fs";
import { type DetectContext, isProviderError, TurnReader } from "@mythra/provider-kit";
import { afterAll, describe, expect, it } from "vitest";
import type { UserInput } from "./generated/v2/UserInput.ts";
import { FakeCodex, fakeOpenOptions, started } from "./testing/fake-script.ts";

const fake = new FakeCodex();
afterAll(() => fake.cleanup());

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const models = (inputModalities: string[]) => ({
  data: [
    {
      id: "fake-codex",
      displayName: "Fake Codex",
      hidden: false,
      isDefault: true,
      inputModalities,
    },
  ],
  nextCursor: null,
});

describe("codex images", () => {
  it("sends attached images as data: URL inputs before the text", async () => {
    const logPath = fake.path("images.log");
    const a = fake.adapter({
      logPath,
      models: models(["text", "image"]),
      turns: [{ id: "t1", steps: [{ reply: true }, started("t1"), { complete: "completed" }] }],
    });
    const s = await a.open(fakeOpenOptions());
    expect(s.init.capabilities.images).toBe(true);
    await new TurnReader(
      s.send({ text: "what is this?", images: [{ mime: "image/png", dataBase64: PNG }] }),
    ).finish(5_000);
    await s.close();
    const line = readFileSync(logPath, "utf8")
      .split("\n")
      .find((l) => l.startsWith("turn/start "));
    const input = JSON.parse(line?.slice("turn/start ".length) ?? "{}").input as UserInput[];
    expect(input).toEqual([
      { type: "image", url: `data:image/png;base64,${PNG}` },
      { type: "text", text: "what is this?", text_elements: [] },
    ]);
  });

  it("a model without image input reports it and refuses images before writing", async () => {
    const a = fake.adapter({ models: models(["text"]), turns: [] });
    const ctx: DetectContext = {
      env: process.env,
      platform: process.platform,
      homeDir: "",
      launcher: fakeOpenOptions().launcher,
    };
    await a.models(ctx);
    const s = await a.open(fakeOpenOptions());
    expect(s.init.capabilities.images).toBe(false);
    let err: unknown;
    try {
      s.send({ text: "x", images: [{ mime: "image/png", dataBase64: PNG }] });
    } catch (e) {
      err = e;
    }
    expect(isProviderError(err, "unsupported")).toBe(true);
    await s.close();
  });
});
