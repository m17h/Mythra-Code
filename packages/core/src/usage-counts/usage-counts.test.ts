// The anonymous usage counts keep their promises (decisions/0023, 0024): one report per finished day, a
// retry that can't count twice, nothing after 7 days, and nothing from while 2.0.0's switch was off.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Settings } from "@mythra/protocol";
import type { UsageReport } from "@mythra/protocol/usage-report";
import { turn } from "@mythra/provider-kit";
import { afterEach, expect, it } from "vitest";
import { realClock } from "../engine/support.ts";
import { Harness, until } from "../engine/testing/harness.ts";
import { USAGE_COUNTS } from "./reporter.ts";

let h: Harness;
afterEach(() => h.close());

const DAY = 24 * 60 * 60_000;

/** An engine whose day and upkeep passes the test moves on, and the server its reports go to. */
async function start() {
  let now = Date.parse("2026-12-26T12:00:00Z");
  let due: (() => void) | null = null;
  const sent: UsageReport[] = [];
  const server = { up: true, reports: new Map<string, UsageReport>() };
  const clock = {
    now: () => now,
    setTimer(ms: number, fn: () => void) {
      if (ms !== USAGE_COUNTS.firstAfterMs && ms !== USAGE_COUNTS.everyMs) {
        return realClock.setTimer(ms, fn);
      }
      due = fn;
      return () => {
        due = null;
      };
    },
  };
  h = await Harness.start(
    { turns: [turn().text("one").end(), turn().text("two").end()] },
    {
      clock,
      usageCounts: {
        app: { version: "2.0.0", channel: "stable", os: "windows", osVersion: 11, arch: "x64" },
        inUse: () => true,
        publicModel: () => "gpt-6-sol",
        async send(report) {
          sent.push(report);
          if (server.up) server.reports.set(`${report.installId} ${report.day}`, report);
          return server.up;
        },
      },
    },
  );
  const pass = async () => {
    const run = await until(() => due);
    due = null;
    run();
    await until(() => due);
  };
  const set = async (patch: object) => {
    await h.ok("settings.update", { patch }, { expectRev: (await settings()).rev });
  };
  const later = (days: number) => {
    now += days * DAY;
  };
  return { sent, server, pass, set, later };
}

const settings = async () => (await h.snapshot<{ settings: Settings }>("settings")).settings;

const SETUP_DONE = { onboarding: { state: "finished" } };

async function runTurn() {
  const { threadId } = await h.newThread(await h.project(), "hello");
  await until(async () => (await h.thread(threadId)).turns[0]?.status === "completed");
}

it("reports a day once it's over, and a retry replaces it", async () => {
  const { sent, server, pass, set, later } = await start();
  await pass();
  await runTurn();
  later(1);
  await pass();
  expect(sent).toEqual([]); // the setup, which says it, is still open
  await set(SETUP_DONE);

  server.up = false;
  await pass();
  await pass();
  expect(sent).toHaveLength(1); // a failed one waits for the next day
  expect(sent[0]).toEqual({
    installId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    day: "2026-12-26",
    version: "2.0.0",
    channel: "stable",
    os: "windows",
    osVersion: 11,
    arch: "x64",
    turns: [{ provider: "codex", model: "gpt-6-sol", count: 1 }],
  });

  server.up = true;
  later(1);
  await pass();
  expect(sent.map((r) => r.day)).toEqual(["2026-12-26", "2026-12-26", "2026-12-27"]);
  expect(sent[1]).toEqual(sent[0]);
  expect([...server.reports.values()].map((r) => r.turns)).toEqual([sent[0]?.turns, []]);
  later(1);
  await pass();
  expect(sent.map((r) => r.day).slice(3)).toEqual(["2026-12-28"]);

  // Nobody was there for over a week: what's left is dropped.
  later(9);
  await pass();
  expect(sent).toHaveLength(4);
});

it("counts someone who had it turned off in 2.0.0 from the update on, and keeps their settings", async () => {
  const { sent, pass, set, later } = await start();
  await set({ ...SETUP_DONE, defaultEffort: "high", notifications: { enabled: false } });
  await pass();
  await runTurn();
  const before = await settings();

  // As 2.0.0 left it: the switch off, and with it no `since` and no days.
  await h.engine.halt();
  const db = new DatabaseSync(join(h.dataDir, "mythra.db"));
  db.exec(`UPDATE settings SET doc = json_set(doc, '$.usageCounts', json('{"enabled":false}'));
           UPDATE usage_install SET since = NULL; DELETE FROM usage_days`);
  db.close();
  later(1 / 24);
  await h.boot();
  expect(await settings()).toEqual(before);
  // A window from before the update can still send the switch: nothing comes of it.
  await set({ usageCounts: { enabled: false } });
  expect(await settings()).toEqual({ ...before, rev: before.rev + 1 });

  await pass();
  later(1);
  await pass();
  // The day of the update, without the turn from before it.
  expect(sent.map((r) => [r.day, r.turns])).toEqual([["2026-12-26", []]]);
  await runTurn();
  later(1);
  await pass();
  expect(sent.map((r) => [r.day, r.turns[0]?.count]).slice(1)).toEqual([["2026-12-27", 1]]);
});
