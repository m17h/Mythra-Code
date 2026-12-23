import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChildTaskStatus } from "../entities/children.ts";
import { AccessLevel } from "../primitives.ts";
import {
  accessFromMcp,
  accessToMcp,
  childStatusToMcp,
  DELEGATION_TOOLS,
  type DelegationToolName,
  McpToolError,
} from "./delegation.ts";
import { agentToolJsonSchema } from "./tools.ts";

const DIR = join(import.meta.dirname, "..", "..", "fixtures", "mcp");
const read = (name: string): unknown => JSON.parse(readFileSync(join(DIR, `${name}.json`), "utf8"));
const TOOLS = Object.keys(DELEGATION_TOOLS) as DelegationToolName[];

describe("/mcp delegation tools", () => {
  it("has exactly one fixture per tool", () => {
    const files = readdirSync(DIR)
      .filter((f) => f.endsWith(".json") && f !== "errors.json")
      .map((f) => f.slice(0, -5));
    expect(files.sort()).toEqual([...TOOLS].sort());
  });

  it.each(TOOLS)("%s: fixture input and result parse", (tool) => {
    const fx = read(tool) as { input: unknown; result: unknown };
    expect(DELEGATION_TOOLS[tool].input.safeParse(fx.input).error).toBeUndefined();
    expect(DELEGATION_TOOLS[tool].result.safeParse(fx.result).error).toBeUndefined();
  });

  it("tool error bodies parse", () => {
    for (const body of read("errors") as unknown[]) expect(McpToolError.parse(body)).toBeTruthy();
  });

  // The advertised JSON Schema is generated from Zod (subagents.md §2.3); this guards against a schema
  // that can't be represented, or one that silently accepts unknown properties.
  it.each([
    ["mythra_delegate_targets", []],
    ["mythra_delegate", ["task"]],
    ["mythra_task_status", ["taskId"]],
    ["mythra_task_cancel", ["taskId"]],
    ["mythra_thread_send", ["threadId", "message"]],
    ["mythra_thread_read", ["threadId"]],
    ["mythra_request_answer", ["requestId"]],
  ] as const)("%s advertises a closed JSON Schema requiring %j", (tool, required) => {
    const schema = agentToolJsonSchema(tool) as {
      additionalProperties?: boolean;
      required?: string[];
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required ?? []).toEqual(required);
  });

  it("rejects a brief over 120,000 characters and a wait over 45 s", () => {
    const { input } = DELEGATION_TOOLS.mythra_delegate;
    expect(input.safeParse({ task: "x".repeat(120_001) }).success).toBe(false);
    expect(input.safeParse({ task: "x", waitMs: 45_001 }).success).toBe(false);
  });

  it("maps access levels and child statuses to the agent-facing names and back", () => {
    for (const level of AccessLevel.options) expect(accessFromMcp(accessToMcp(level))).toBe(level);
    for (const status of ChildTaskStatus.options)
      expect(() => childStatusToMcp(status)).not.toThrow();
    expect(childStatusToMcp("awaitingLaunchApproval")).toBe("awaiting_launch_approval");
  });
});
