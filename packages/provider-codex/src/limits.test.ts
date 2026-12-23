// Plan limits from Codex: the read (a scrubbed recording of `account/rateLimits/read`, 0.177.1)
// and the sparse per-bucket push, through the fake app-server so the runtime's routing is real.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  buildProviderEnv,
  createProcessLauncher,
  type DetectContext,
  type LimitsReport,
  TurnReader,
} from "@mythra/provider-kit";
import { afterAll, describe, expect, it } from "vitest";
import { limitsReport, parseRateLimits } from "./account.ts";
import { FakeCodex, FIXTURES_DIR, fakeOpenOptions, started } from "./testing/fake-script.ts";

const recorded = JSON.parse(readFileSync(join(FIXTURES_DIR, "rate-limits-read.json"), "utf8"))
  .result as unknown;
const WEEKLY_RESET = new Date(1798321791 * 1000).toISOString();

const fake = new FakeCodex();
afterAll(() => fake.cleanup());

const ctx = (): DetectContext => ({
  env: buildProviderEnv({ parent: process.env }),
  platform: process.platform,
  homeDir: homedir(),
  launcher: createProcessLauncher(),
});

/** One process for the reads and the session, as in the app (idle runtimes stay up briefly). */
const shared = { supervisorOptions: { idleMs: 5_000, closeGraceMs: 500, restartGraceMs: 20 } };

const push = (rateLimits: Record<string, unknown>) => ({
  out: { method: "account/rateLimits/updated", params: { rateLimits } },
});

describe("codex plan limits", () => {
  // quirk: CODEX-028
  it("names windows by their length: a Pro Lite read has only a weekly primary", () => {
    expect(limitsReport(parseRateLimits(recorded), "snapshot")).toEqual({
      kind: "snapshot",
      windows: [{ window: "weekly", usedPercent: 23, resetsAt: WEEKLY_RESET }],
    });
    // An empty read clears; an empty push changes nothing.
    expect(limitsReport(parseRateLimits({ rateLimits: {} }), "snapshot")?.windows).toEqual([]);
  });

  // quirk: CODEX-054
  it("a push updates only the windows it carries, and only for the plan's own bucket", () => {
    const sparse = parseRateLimits({
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: null },
        secondary: null,
      },
    });
    expect(limitsReport(sparse, "update")).toEqual({
      kind: "update",
      windows: [{ window: "5h", usedPercent: 40 }],
    });
    const other = parseRateLimits({
      rateLimits: {
        limitId: "codex_bengalfox",
        primary: { usedPercent: 90, windowDurationMins: 300, resetsAt: 1798000000 },
      },
    });
    expect(limitsReport(other, "update")).toBeNull();
  });

  it("reads through the adapter and hears pushes from a running app-server", async () => {
    const a = fake.adapter(
      {
        rateLimits: recorded,
        turns: [
          {
            id: "u1",
            steps: [
              { reply: true },
              started("u1"),
              push({
                limitId: "codex_bengalfox",
                primary: { usedPercent: 99, windowDurationMins: 300, resetsAt: null },
              }),
              push({
                limitId: "codex",
                primary: { usedPercent: 24, windowDurationMins: 10080, resetsAt: 1798321791 },
                secondary: null,
              }),
              { complete: "completed" },
            ],
          },
        ],
      },
      shared,
    );
    expect(await a.limits?.read(ctx())).toEqual({
      kind: "snapshot",
      windows: [{ window: "weekly", usedPercent: 23, resetsAt: WEEKLY_RESET }],
    });
    const heard: LimitsReport[] = [];
    const off = a.limits?.subscribe((r) => heard.push(r));
    const s = await a.open(fakeOpenOptions());
    await new TurnReader(s.send({ text: "go" })).finish(5_000);
    off?.();
    await s.close();
    // Each push names the CODEX_HOME it came from, so the engine can tell accounts apart (M3.38).
    expect(heard).toEqual([
      {
        kind: "update",
        windows: [{ window: "weekly", usedPercent: 24, resetsAt: WEEKLY_RESET }],
        home: expect.any(String),
      },
    ]);
  });

  it("doesn't read quota under API-key billing", async () => {
    const a = fake.adapter({ turns: [], account: { account: { type: "apiKey" } } }, shared);
    expect(await a.limits?.read(ctx())).toBeNull();
  });
});

it("reads a reset that isn't a time as unknown instead of throwing in the reader", () => {
  const primary = { usedPercent: 5, windowDurationMins: 300, resetsAt: 1e20 };
  expect(parseRateLimits({ rateLimits: { primary } }).windows).toMatchObject([{ resetsAt: null }]);
});
