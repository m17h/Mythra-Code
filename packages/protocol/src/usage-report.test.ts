// What Mythra sends about how it's used is a promise to its users (decisions/0023). A field added here
// without changing that decision fails.
import { expect, it } from "vitest";
import { UsageReport } from "./usage-report.ts";

const report = {
  installId: "00000000-0000-4000-8000-000000000000",
  day: "2026-12-26",
  version: "2.0.0",
  channel: "stable",
  os: "windows",
  osVersion: 11,
  arch: "x64",
  turns: [{ provider: "claude", model: "claude-opus-5-6", count: 14 }],
};

it("holds what decision 0023 lists, and nothing else gets in", () => {
  expect(Object.keys(UsageReport.shape)).toEqual([
    "installId",
    "day",
    "version",
    "channel",
    "os",
    "osVersion",
    "arch",
    "turns",
  ]);
  expect(Object.keys(UsageReport.shape.turns.element.shape)).toEqual([
    "provider",
    "model",
    "count",
  ]);
  expect(UsageReport.parse(report)).toEqual(report);
  expect(UsageReport.safeParse({ ...report, hostName: "PC" }).success).toBe(false);
  const turns = [{ ...report.turns[0], thread: "Fix the login" }];
  expect(UsageReport.safeParse({ ...report, turns }).success).toBe(false);
});
