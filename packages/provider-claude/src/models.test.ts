// The model list is Claude Code's own (fixtures/claude/models.json, recorded): what an update of it
// adds shows up with its version in the name, and a list that lacks a released model says why.
// quirk: CLAUDE-085
import { readFileSync } from "node:fs";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { expect, it } from "vitest";
import { FIXTURE_DIR } from "./fake/harness.ts";
import { toProviderModels } from "./probe.ts";
import { MIN_CLAUDE_VERSION, newerModels } from "./version.ts";

type Recorded = Record<"signedIn" | "apiKey", { version: string; models: ModelInfo[] }>;
const recorded: Recorded = JSON.parse(readFileSync(`${FIXTURE_DIR}models.json`, "utf8"));
const listed = (models: ModelInfo[]) =>
  toProviderModels(models).map((m) => `${m.id}: ${m.label}${m.default ? " (default)" : ""}`);

it("lists what each Claude Code version knows, by versioned names (CLAUDE-085)", () => {
  expect(listed(recorded.signedIn.models).slice(0, 5)).toEqual([
    "opus: Opus 5.5 (default)",
    "fable: Fable 5.2",
    "sonnet: Sonnet 5.5",
    "haiku: Haiku 5.5",
    "claude-fable-5-1: Fable 5.1",
  ]);
  expect(listed(recorded.apiKey.models)).toEqual([
    "opus: Opus 5.6 (default)",
    "fable: Fable 5.2",
    "sonnet: Sonnet 5.6",
    "haiku: Haiku 5.5",
  ]);
});

it("names the released models an older version can't run", () => {
  const missing = {
    models: ["Opus 5.6", "Sonnet 5.6"],
    version: "2.1.354",
    update: "claude update",
  };
  expect(newerModels(recorded.signedIn.version)).toEqual(missing);
  expect(newerModels(MIN_CLAUDE_VERSION)).toEqual(missing);
  expect(newerModels("2.1.354")).toBeUndefined();
  expect(newerModels(recorded.apiKey.version)).toBeUndefined();
});
