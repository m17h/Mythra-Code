import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { FollowUpWhen } from "../entities/project-config.ts";
import { McpToolError } from "./delegation.ts";
import {
  FOLLOWUP_TOOLS,
  type FollowUpToolName,
  followUpWhenFromMcp,
  followUpWhenToMcp,
} from "./followups.ts";

const DIR = join(import.meta.dirname, "..", "..", "fixtures", "mcp", "followups");
const read = (name: string): unknown => JSON.parse(readFileSync(join(DIR, `${name}.json`), "utf8"));
const TOOLS = Object.keys(FOLLOWUP_TOOLS) as FollowUpToolName[];

describe("/mcp thread launch and follow-up tools", () => {
  it("has exactly one fixture per tool", () => {
    const files = readdirSync(DIR)
      .filter((f) => f.endsWith(".json") && f !== "errors.json")
      .map((f) => f.slice(0, -5));
    expect(files.sort()).toEqual([...TOOLS].sort());
  });

  it.each(TOOLS)("%s: fixture input and result parse", (tool) => {
    const fx = read(tool) as { input: unknown; result: unknown };
    expect(FOLLOWUP_TOOLS[tool].input.safeParse(fx.input).error).toBeUndefined();
    expect(FOLLOWUP_TOOLS[tool].result.safeParse(fx.result).error).toBeUndefined();
  });

  it("tool error bodies parse", () => {
    for (const body of read("errors") as unknown[]) expect(McpToolError.parse(body)).toBeTruthy();
  });

  // Claude Code and Codex reject or mangle open schemas; every input is closed (subagents.md §2.3).
  it.each([
    ["mythra_thread_launch", ["brief"]],
    ["mythra_followup_create", ["threadId", "when"]],
    ["mythra_followup_list", []],
    ["mythra_followup_cancel", ["followUpId"]],
  ] as const)("%s advertises a closed JSON Schema requiring %j", (tool, required) => {
    const schema = z.toJSONSchema(FOLLOWUP_TOOLS[tool].input, { io: "input" }) as {
      additionalProperties?: boolean;
      required?: string[];
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required ?? []).toEqual(required);
  });

  it("bounds the delay to one day and maps conditions both ways", () => {
    const { input } = FOLLOWUP_TOOLS.mythra_followup_create;
    const base = { threadId: "thr_x", when: "after_delay" };
    expect(input.safeParse({ ...base, delayMinutes: 1440 }).success).toBe(true);
    expect(input.safeParse({ ...base, delayMinutes: 1441 }).success).toBe(false);
    expect(input.safeParse({ ...base, delayMinutes: 0 }).success).toBe(false);
    for (const w of FollowUpWhen.options) expect(followUpWhenFromMcp(followUpWhenToMcp(w))).toBe(w);
  });
});
