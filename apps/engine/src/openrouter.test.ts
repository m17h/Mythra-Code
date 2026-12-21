// OpenRouter in the engine (M3.25): its key is the dictation key, one entry the voice feature keeps
// and never puts in an event, a row, a reply or a log line; Settings' `providers.setKey|clearKey`
// change it and re-detect the provider once the command commits; and OpenRouter's list prices
// reach cost estimates and spending limits by the exact model id.
import type { OpenRouterCatalog } from "@mythra/provider-codex";
import { findPrice } from "@mythra/usage";
import { memoryBackend } from "@mythra/voice";
import { afterEach, describe, expect, it } from "vitest";
import { FeatureHarness, until } from "./features/test-harness.ts";
import { suggestedModel } from "./features/titles.ts";
import { openRouterKey, pricingWith } from "./openrouter.ts";

let h: FeatureHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("openrouter in the engine", () => {
  it("keeps its key in the dictation entry, and out of every event, row, reply and log line", async () => {
    const backend = memoryBackend();
    let changes = 0;
    h = await FeatureHarness.start({
      voice: {
        backend,
        keyChanged: async () => {
          changes++;
        },
      },
    });
    const key = `sk-or-v1-${"k3y".repeat(12)}`;
    const replies: unknown[] = [];
    // An OpenAI dictation key is never handed to OpenRouter; saving an OpenRouter key replaces it.
    replies.push(await h.dispatch("voice.setKey", { provider: "openai", key: "sk-dictation" }));
    expect(await openRouterKey(backend)).toMatchObject({
      key: null,
      note: expect.stringContaining("replaces it"),
    });
    replies.push(await h.dispatch("providers.setKey", { provider: "openrouter", key }));
    expect(await openRouterKey(backend)).toMatchObject({ key });
    expect(await h.query("voice.status", {})).toMatchObject({ provider: "openrouter" });
    // Only OpenRouter has a key Mythra keeps.
    const refused = await h.dispatch("providers.setKey", { provider: "codex", key });
    expect(refused.ok).toBe(false);
    replies.push(refused);
    replies.push(await h.dispatch("providers.clearKey", { provider: "openrouter" }));
    expect((await openRouterKey(backend)).key).toBeNull();
    // Removing the provider's key leaves an OpenAI dictation key alone.
    replies.push(await h.dispatch("voice.setKey", { provider: "openai", key: "sk-dictation" }));
    replies.push(await h.dispatch("providers.clearKey", { provider: "openrouter" }));
    expect(await h.query("voice.status", {})).toMatchObject({ provider: "openai" });
    // Each change that committed re-detected the provider; the refused one didn't commit.
    await until(() => changes === 5);

    const store = h.engine.store;
    const tables = await store.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    );
    const rows = await Promise.all(tables.map((t) => store.all(`SELECT * FROM "${t.name}"`)));
    const logs = h.errors.map((e) => `${e.message} ${String(e.err)} ${(e.err as Error)?.stack}`);
    for (const text of [JSON.stringify(replies), JSON.stringify(rows), logs.join("\n")]) {
      expect(text).not.toContain(key);
    }
  });

  it("prices its models from OpenRouter's list by the exact id, and never picks a free one", () => {
    const price = (input: number, output: number) => ({
      input,
      output,
      cacheRead: input,
      cacheWrite: input,
    });
    const model = (id: string, p: ReturnType<typeof price> | null) => ({
      id,
      label: id,
      images: false,
      reasoning: false,
      price: p,
    });
    const list: OpenRouterCatalog = {
      fetchedAt: "2026-12-20T10:00:00.000Z",
      source: "user",
      models: [
        model("openai/gpt-4o-2024-08-06", price(2.5, 10)),
        model("openai/gpt-4o", price(5, 15)),
        model("meta/free:free", price(0, 0)),
        model("meta/variable", null),
      ],
    };
    let current: OpenRouterCatalog | null = null;
    const table = pricingWith(() => current);
    const at = new Date("2026-12-20T12:00:00Z");
    expect(findPrice(table(), "openrouter", "openai/gpt-4o", at)).toBeNull();
    current = list;
    // Normalizing would strip both ids to `gpt-4o`.
    expect(findPrice(table(), "openrouter", "openai/gpt-4o-2024-08-06", at)).toMatchObject({
      input: 2.5,
      output: 10,
      estimate: true,
    });
    expect(findPrice(table(), "openrouter", "OpenAI/GPT-4o", at)).toMatchObject({ input: 5 });
    // A variable price is unknown, never $0.
    expect(findPrice(table(), "openrouter", "meta/variable", at)).toBeNull();
    expect(table()).toBe(table());

    // Titles go to the cheapest priced model, never to a free route whose provider may keep prompts.
    const ids = list.models.map((m) => ({
      id: m.id,
      provider: "openrouter" as const,
      label: m.label,
      pricingKey: m.id,
    }));
    expect(suggestedModel("openrouter", ids, at, table())).toBe("openai/gpt-4o-2024-08-06");
  });
});
