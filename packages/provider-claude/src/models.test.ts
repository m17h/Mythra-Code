// The model list is Claude Code's own (fixtures/claude/models.json, recorded), plus the released models
// an older version runs without listing them. One the API refuses fails the turn by name.
// quirk: CLAUDE-085, CLAUDE-087
import { readFileSync } from "node:fs";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import type { NormalizedEvent } from "@mythra/provider-kit";
import { expect, it } from "vitest";
import { FIXTURE_DIR, fakeClaudeAdapter, fakeOpenOptions } from "./fake/harness.ts";
import { toProviderModels } from "./models.ts";
import { classifyFailure } from "./usage.ts";

type Recorded = Record<"signedIn" | "apiKey", { version: string; models: ModelInfo[] }>;
const recorded: Recorded = JSON.parse(readFileSync(`${FIXTURE_DIR}models.json`, "utf8"));
const names = (models: ModelInfo[], version: string) =>
  toProviderModels(models, version).map(
    (m) => `${m.id}: ${m.label}${m.default ? " (default)" : ""}${m.unlisted ? " (unlisted)" : ""}`,
  );
const defaults = (models: ModelInfo[], version: string) =>
  names(models, version).filter((n) => n.includes("(default)"));

it("adds the released models an older version runs but doesn't list (CLAUDE-085)", () => {
  const { models, version } = recorded.signedIn;
  expect(names(models, version).slice(0, 7)).toEqual([
    "opus: Opus 5.5",
    "claude-opus-5-6: Opus 5.6 (default) (unlisted)",
    "fable: Fable 5.2",
    "sonnet: Sonnet 5.5",
    "claude-sonnet-5-6: Sonnet 5.6 (unlisted)",
    "haiku: Haiku 5.5",
    "claude-fable-5-1: Fable 5.1",
  ]);
  // From 2.1.354 the list is the CLI's alone: what it leaves out (an organization's choice) stays out.
  expect(names(models, "2.1.354").join()).not.toContain("5.6");
  expect(names(recorded.apiKey.models, recorded.apiKey.version)).toEqual([
    "opus: Opus 5.6 (default)",
    "fable: Fable 5.2",
    "sonnet: Sonnet 5.6",
    "haiku: Haiku 5.5",
  ]);
});

it("makes the newest Opus the default, whatever Claude Code's own is (decisions/0019, G5)", () => {
  const row = (value: string, resolvedModel: string) =>
    ({ value, resolvedModel, displayName: value, description: "" }) as ModelInfo;
  const { models, version } = recorded.apiKey;
  const rest = models.filter((m) => m.value !== "default");
  // The user's own Claude settings can make its default another family, or an older Opus.
  expect(defaults([row("default", "claude-sonnet-5-6"), ...rest], version)).toEqual([
    "opus: Opus 5.6 (default)",
  ]);
  // A later one takes over by itself. Its version counts, not its place or its release date.
  const later = [row("claude-opus-5", "claude-opus-5-20270101"), ...models];
  later.push(row("claude-opus-5-10", "claude-opus-5-10"));
  expect(defaults(later, "9.0.0")).toEqual(["claude-opus-5-10: claude-opus-5-10 (default)"]);
  // Two rows of one version: Claude Code's own default of them.
  const twice = [row("default", "claude-opus-6[1m]"), row("opus", "claude-opus-6")];
  twice.push(row("opus[1m]", "claude-opus-6[1m]"));
  expect(defaults(twice, "9.0.0")).toEqual(["opus[1m]: opus[1m] (default)"]);
  // No Opus at all: Claude Code's own.
  const none = [row("default", "claude-haiku-5-5"), ...rest.filter((m) => m.value !== "opus")];
  expect(defaults(none, version)).toEqual(["haiku: Haiku 5.5 (default)"]);
});

it("fails the turn when the API refuses such a model, and no other model answers (CLAUDE-087)", async () => {
  const session = await fakeClaudeAdapter().open({
    ...fakeOpenOptions("scenario:modelRefused"),
    model: "claude-sonnet-5-6",
  });
  const events: NormalizedEvent[] = [];
  for await (const e of session.send({ text: "hi" })) events.push(e);
  await session.close();
  expect(events.at(-1)).toEqual({
    type: "turn.ended",
    status: "failed",
    error: {
      kind: "unknown",
      message:
        "Claude refused claude-sonnet-5-6: it may not exist, or your account may not have access to it. Pick another model.",
    },
  });
});

it("says which version a model needs when the API asks for one (CLAUDE-024)", () => {
  const result =
    "API Error: 400 Claude Code 2.1.219 does not support this model; version 2.1.255 or newer is required.";
  const none = { assistantError: "invalid_request", rejected: false, rejectedResetsAt: null };
  expect(classifyFailure({ result, api_error_status: 400 }, none).message).toBe(
    "This model needs Claude Code 2.1.255 or later. Update it in Settings › Updates, or pick another model.",
  );
});
