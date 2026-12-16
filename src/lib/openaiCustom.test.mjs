import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "./appConfig.ts";
import { childAgentReasoningEffort, childAgentTurnBillsApiKey } from "./childAgents.ts";
import { turnStartParams } from "./turnConfig.ts";
import { isTextModelId, mergeOpenAiCustomModels, normalizeOpenAiCustomBaseUrl, openAiCustomModelError, sanitizeOpenAiCustomBaseUrl, sanitizeOpenAiCustomModels } from "./openaiCustom.ts";

const DEFAULT = "https://api.experientiallabs.ai/v1";

// The same cases as native's `base_urls_normalize_without_forcing_v1`. Settings
// must accept and store exactly what the relay will send the key to.
test("a base URL normalizes the way the relay does", () => {
  for (const [typed, expected] of [
    ["", DEFAULT],
    ["  https://api.experientiallabs.ai/  ", DEFAULT],
    ["https://api.experientiallabs.ai/v1/", DEFAULT],
    ["https://api.experientiallabs.ai/v1/responses", DEFAULT],
    ["https://api.experientiallabs.ai/v1/chat/completions/", DEFAULT],
    ["https://api.experientiallabs.ai/models", DEFAULT],
    ["https://proxy.example/openai/beta", "https://proxy.example/openai/beta"],
    ["https://proxy.example/x/models/responses", "https://proxy.example/x/models"],
    ["http://127.0.0.1:8080", "http://127.0.0.1:8080/v1"],
    ["http://[::1]:8080/api", "http://[::1]:8080/api"],
    ["http://192.168.1.4/v1", "http://192.168.1.4/v1"],
    ["http://studio.local:9000/v1", "http://studio.local:9000/v1"],
  ]) assert.deepEqual(normalizeOpenAiCustomBaseUrl(typed), { ok: true, url: expected }, typed);
});

test("a base URL that could leak the key is refused", () => {
  for (const typed of [
    "api.experientiallabs.ai/v1",
    "ftp://api.experientiallabs.ai",
    "http://api.experientiallabs.ai/v1",
    "http://8.8.8.8/v1",
    "http://127.0.0.1.example.com/v1",
    "https://user:pass@api.experientiallabs.ai/v1",
    "https://api.experientiallabs.ai/v1?key=1",
    "https://api.experientiallabs.ai/v1#x",
  ]) assert.equal(normalizeOpenAiCustomBaseUrl(typed).ok, false, typed);
});

test("OpenAI's address is refused when typed, and 1.36.0's saved default becomes the new one", () => {
  for (const url of ["https://api.openai.com/v1", "https://API.openai.com", " https://api.openai.com/v1/responses/ "]) {
    const typed = normalizeOpenAiCustomBaseUrl(url);
    assert.equal(typed.ok, false, url);
    assert.match(typed.error, /OpenAI keys go in the OpenAI section/);
    assert.equal(sanitizeOpenAiCustomBaseUrl(url), DEFAULT, url);
  }
  assert.equal(sanitizeOpenAiCustomBaseUrl(""), DEFAULT);
  assert.equal(sanitizeOpenAiCustomBaseUrl(undefined), DEFAULT);
  // Any other saved address is the user's own and stays.
  assert.equal(sanitizeOpenAiCustomBaseUrl("https://proxy.example/v1"), "https://proxy.example/v1");
  assert.equal(sanitizeOpenAiCustomBaseUrl("https://api.openai.com/v2"), "https://api.openai.com/v2");
  assert.equal(normalizeOpenAiCustomBaseUrl("https://api.openai.com./v2").ok, false);
});

test("added models lead the list, win over the server's entry and are never hidden", () => {
  const listed = [{ id: "gpt-a", added: false, ownedBy: "openai", contextWindow: 1000 }, { id: "gpt-b", added: false }];
  assert.deepEqual(
    mergeOpenAiCustomModels([{ id: "secret-image-1" }, { id: "gpt-a", contextWindow: 5 }], listed).map(({ id, added, contextWindow }) => [id, added, contextWindow]),
    [["secret-image-1", true, undefined], ["gpt-a", true, 5], ["gpt-b", false, undefined]],
  );
  assert.equal(isTextModelId("text-embedding-3-large"), false);
  assert.equal(isTextModelId("gpt-image-1"), false);
  assert.equal(isTextModelId("gpt-5.6-sol"), true);
});

test("a typed model ID stays within the shortest native limit", () => {
  assert.equal(openAiCustomModelError("m".repeat(128), []), null);
  assert.ok(openAiCustomModelError("m".repeat(129), []));
  assert.ok(openAiCustomModelError("two words", []));
  assert.ok(openAiCustomModelError("a", [{ id: "a" }]));
  assert.deepEqual(sanitizeOpenAiCustomModels([{ id: " a ", contextWindow: 10.9 }, { id: "a" }, { id: "" }, null, { id: "b", contextWindow: -1 }]), [{ id: "a", contextWindow: 10 }, { id: "b" }]);
  assert.deepEqual(sanitizeOpenAiCustomModels(undefined), []);
});

test("every sub-agent turn bills the key, whatever the model is called", () => {
  for (const model of ["gpt-5.6-sol", "vendor/model:free", "local", ""]) {
    assert.equal(childAgentTurnBillsApiKey("openai_custom", model, { openAiCustomReady: true }), true, model);
  }
});

// Codex keeps a thread's last effort when none is sent, and reads `ultra` as
// `medium` on a model it doesn't know.
test("Default clears the previous effort and ultra stops at max", () => {
  const start = (edit) => turnStartParams({ ...DEFAULT_SETTINGS, provider: "openai_custom", model: "m", ultra: false, ...edit }, "t", "/p", []);
  const cleared = start({ reasoningEffort: "default" });
  assert.equal(cleared.collaborationMode.settings.reasoning_effort, null);
  assert.ok(cleared.effort === undefined || cleared.effort === null);
  for (const edit of [{ reasoningEffort: "ultra" }, { reasoningEffort: "high", ultra: true }]) {
    assert.equal(start(edit).effort, "max");
    assert.equal(start(edit).collaborationMode.settings.reasoning_effort, "max");
  }
  const target = { provider: "openai_custom", model: "m", reasoningMode: "fixed", reasoningEffort: "ultra", reasoningMaxEffort: "ultra" };
  assert.equal(childAgentReasoningEffort(target, "high"), "max");
  assert.equal(childAgentReasoningEffort({ ...target, reasoningMode: "inherit" }, "ultra"), "max");
  assert.equal(childAgentReasoningEffort({ ...target, provider: "openai", reasoningMode: "inherit" }, "default"), "medium");
});
