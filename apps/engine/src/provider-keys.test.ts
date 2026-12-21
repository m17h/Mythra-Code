// Claude's and Codex's API keys in the engine (M3.32, decisions/0011): each in its own keychain
// entry, apart from the dictation key OpenRouter shares, so saving or removing one never touches
// another; `providers.setKey|clearKey` re-detect that provider once the command commits; and a key
// never shows up in a reply, a stored row or a log line.
import { memoryBackend, readOpenRouterKey, readProviderKey } from "@mythra/voice";
import { afterEach, expect, it } from "vitest";
import { FeatureHarness, until } from "./features/test-harness.ts";

let h: FeatureHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it("keeps each provider's key in its own entry, and out of every reply, row and log line", async () => {
  const dictation = memoryBackend();
  const claude = memoryBackend();
  const codex = memoryBackend();
  const harness = await FeatureHarness.start({
    voice: { backend: dictation },
    providerKeys: { claude, codex },
  });
  h = harness;
  const claudeKey = `sk-ant-api03-${"c1a".repeat(12)}`;
  const codexKey = `sk-proj-${"c0d".repeat(12)}`;
  const replies: unknown[] = [];

  replies.push(await harness.dispatch("voice.setKey", { provider: "openrouter", key: "sk-or-x" }));
  // A pasted key is trimmed; one with a break inside is refused before it reaches the keychain.
  replies.push(
    await harness.dispatch("providers.setKey", { provider: "claude", key: ` ${claudeKey}\n` }),
  );
  const refused = await harness.dispatch("providers.setKey", {
    provider: "codex",
    key: `${codexKey} ${codexKey}`,
  });
  expect(refused.ok).toBe(false);
  replies.push(refused);
  replies.push(await harness.dispatch("providers.setKey", { provider: "codex", key: codexKey }));
  expect(await readProviderKey(claude)).toBe(claudeKey);
  expect(await readProviderKey(codex)).toBe(codexKey);
  expect((await readOpenRouterKey(dictation)).key).toBe("sk-or-x");

  // Removing one key leaves the others, the dictation key included.
  replies.push(await harness.dispatch("providers.clearKey", { provider: "claude" }));
  expect(await readProviderKey(claude)).toBeNull();
  expect(await readProviderKey(codex)).toBe(codexKey);
  expect((await readOpenRouterKey(dictation)).key).toBe("sk-or-x");
  replies.push(await harness.dispatch("providers.clearKey", { provider: "openrouter" }));
  expect((await readOpenRouterKey(dictation)).key).toBeNull();
  expect(await readProviderKey(codex)).toBe(codexKey);

  // Each change that committed re-detected that provider; the refused one didn't commit.
  await until(() => harness.keyChanges.length === 3);
  expect(harness.keyChanges).toEqual(["claude", "codex", "claude"]);

  const store = harness.engine.store;
  const tables = await store.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  );
  const rows = await Promise.all(tables.map((t) => store.all(`SELECT * FROM "${t.name}"`)));
  const logs = harness.errors.map(
    (e) => `${e.message} ${String(e.err)} ${(e.err as Error)?.stack}`,
  );
  for (const text of [JSON.stringify(replies), JSON.stringify(rows), logs.join("\n")]) {
    for (const key of [claudeKey, codexKey]) expect(text).not.toContain(key);
  }
});
