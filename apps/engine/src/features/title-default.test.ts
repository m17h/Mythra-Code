// Who writes thread titles until the user chooses (decisions/0017, 9): Luna before Haiku, the newest
// by version and not by spelling, nobody when neither is ready, and always what's ready now.
import type { ModelInfo, ProviderId } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { automaticTitleModel, newestOf } from "./title-default.ts";

type Row = string | Pick<ModelInfo, "id" | "label" | "pricingKey">;
const models = (provider: ProviderId, rows: readonly Row[]): ModelInfo[] =>
  rows.map((r) => ({ provider, ...(typeof r === "string" ? { id: r, label: r } : r) }));

const LUNA = models("codex", ["gpt-6.3-astra", "gpt-6-luna", "gpt-5.6-luna"]);
const HAIKU = models("claude", [
  { id: "opus", label: "Opus", pricingKey: "claude-opus-5-5" },
  { id: "haiku", label: "Haiku", pricingKey: "claude-haiku-5-5" },
]);
const luna = { provider: "codex", model: "gpt-6-luna" };
const haiku = { provider: "claude", model: "haiku" };

type Ready = Partial<Record<ProviderId, ModelInfo[]>>;
const pick = (ready: Ready) => automaticTitleModel(async (p) => ready[p] ?? null);

describe("the automatic title model", () => {
  it.each<[string, Ready, unknown]>([
    ["Codex only", { codex: LUNA }, luna],
    ["Claude Code only", { claude: HAIKU }, haiku],
    ["both", { claude: HAIKU, codex: LUNA }, luna],
    ["neither", {}, null],
    ["Codex without a Luna", { codex: models("codex", ["gpt-6.3-astra"]), claude: HAIKU }, haiku],
    [
      "only another provider's Luna and Haiku",
      { openrouter: models("openrouter", ["openai/gpt-6-luna", "anthropic/claude-haiku-4.5"]) },
      null,
    ],
  ])("%s", async (_, ready, expected) => {
    expect(await pick(ready)).toEqual(expected);
  });

  it("follows what's ready", async () => {
    const ready: Ready = { claude: HAIKU };
    expect(await pick(ready)).toEqual(haiku);
    ready.codex = LUNA;
    expect(await pick(ready)).toEqual(luna);
    delete ready.codex;
    expect(await pick(ready)).toEqual(haiku);
    delete ready.claude;
    expect(await pick(ready)).toBeNull();
  });
});

it.each<[string, Row[], string | null]>([
  ["luna", ["gpt-6-luna", "gpt-7-luna", "gpt-6.3-luna"], "gpt-7-luna"],
  ["luna", ["gpt-6.9-luna", "gpt-6.10-luna"], "gpt-6.10-luna"],
  ["luna", ["gpt-6-luna", "gpt-6.1-luna"], "gpt-6.1-luna"],
  ["luna", ["gpt-9-luna", "gpt-10-luna"], "gpt-10-luna"],
  // A date isn't a version, on either side of the name.
  ["luna", ["gpt-6-luna-2026-11-30", "gpt-6.1-luna"], "gpt-6.1-luna"],
  ["haiku", ["claude-haiku-4-5-20251001", "claude-haiku-6"], "claude-haiku-6"],
  [
    "haiku",
    ["claude-3-5-haiku-20241022", "claude-haiku-4-5-20251001"],
    "claude-haiku-4-5-20251001",
  ],
  // Claude Code's alias counts as the model it stands for, or as the latest when it doesn't say.
  [
    "haiku",
    ["claude-haiku-4-5-20251001", { id: "haiku", label: "Haiku", pricingKey: "claude-haiku-5-5" }],
    "haiku",
  ],
  [
    "haiku",
    [{ id: "haiku", label: "Haiku", pricingKey: "claude-haiku-5-5" }, "claude-haiku-6"],
    "claude-haiku-6",
  ],
  ["haiku", ["claude-haiku-5-5", "haiku"], "haiku"],
  // Only the whole word is the family.
  ["luna", ["gpt-7-lunar"], null],
])("the newest %s of %j is %s", (family, rows, expected) => {
  expect(newestOf(family, models("codex", rows))?.id ?? null).toBe(expected);
});
