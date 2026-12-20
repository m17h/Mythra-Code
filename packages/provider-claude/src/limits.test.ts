// Plan limits from Claude: the SDK's structured `/usage` answer (a scrubbed recording) and the
// `rate_limit_event` push as the recorded turns carry it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type LimitsReport, readFixture, replayFixture } from "@mythra/provider-kit";
import { describe, expect, it } from "vitest";
import { FIXTURE_DIR } from "./fake/harness.ts";
import { rateLimitReport, usageReport } from "./limits.ts";
import { ClaudeParser } from "./parser.ts";

describe("claude plan limits", () => {
  // quirk: CLAUDE-048
  it("reads the usage answer: 0-100, null windows left out, per-model weekly windows named", () => {
    const fx = JSON.parse(readFileSync(join(FIXTURE_DIR, "usage-read.json"), "utf8"));
    expect(usageReport(fx.answer)).toEqual({
      kind: "snapshot",
      windows: [
        { window: "weekly", usedPercent: 94, resetsAt: "2026-12-20T22:00:00.000Z" },
        { window: "weekly Fable", usedPercent: 0, resetsAt: "2026-12-20T22:00:00.000Z" },
      ],
    });
    // API key, Bedrock, Vertex: plan limits don't apply.
    expect(usageReport({ rate_limits_available: false, rate_limits: null })).toBeNull();
  });

  // quirk: CLAUDE-045, CLAUDE-073
  it("hears rate_limit_event in a recorded turn: utilization is 0-1", () => {
    const heard: LimitsReport[] = [];
    const parser = new ClaudeParser();
    parser.onLimits = (r) => heard.push(r);
    replayFixture(readFixture(join(FIXTURE_DIR, "stream.jsonl")), parser);
    expect(heard).toEqual([
      {
        kind: "update",
        windows: [
          {
            window: "weekly",
            usedPercent: 77,
            resetsAt: new Date(1797804000 * 1000).toISOString(),
          },
        ],
      },
    ]);
  });

  it("a rejected window without utilization is used up; overage buckets aren't plan windows", () => {
    expect(
      rateLimitReport({ status: "rejected", resetsAt: 1_900_000_000, rateLimitType: "five_hour" }),
    ).toEqual({
      kind: "update",
      windows: [
        { window: "5h", usedPercent: 100, resetsAt: new Date(1_900_000_000_000).toISOString() },
      ],
    });
    expect(rateLimitReport({ status: "allowed", rateLimitType: "overage" })).toBeNull();
    // An `allowed` event without utilization only moves the reset.
    expect(rateLimitReport({ status: "allowed", rateLimitType: "seven_day" })).toEqual({
      kind: "update",
      windows: [{ window: "weekly" }],
    });
  });
});
