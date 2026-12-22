// The first-run setup (settings.onboarding) is the engine's to start and to end: only a new data
// folder gets it, it goes on where it was after a restart, and finished is for good. Someone who
// upgrades is never put through it, whatever a client sends.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Settings } from "@mythra/protocol";
import { afterEach, expect, it } from "vitest";
import { Harness } from "./testing/harness.ts";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

const settings = async (e: Harness) =>
  (await e.snapshot<{ settings: Settings }>("settings")).settings;
const update = async (e: Harness, patch: object) =>
  e.ok("settings.update", { patch }, { expectRev: (await settings(e)).rev });

it("starts for a new data folder, goes on after a restart, and never comes back once finished", async () => {
  const engine = await Harness.start({ turns: [] });
  h = engine;
  expect((await settings(engine)).onboarding).toEqual({ state: "active", step: "welcome" });

  await update(engine, { onboarding: { step: "project" } });
  await update(engine, { usage: { show: "used" } });
  await engine.crashAndRestart();
  expect((await settings(engine)).onboarding).toEqual({ state: "active", step: "project" });

  await update(engine, { onboarding: { state: "finished", step: "tour" } });
  await update(engine, { onboarding: { state: "active", step: "welcome" } });
  await engine.crashAndRestart();
  expect((await settings(engine)).onboarding).toEqual({ state: "finished", step: "tour" });
});

it("never shows for a data folder from before it, even one with no setting saved", async () => {
  const engine = await Harness.start({ turns: [] });
  h = engine;
  await engine.engine.halt();
  const db = new DatabaseSync(join(engine.dataDir, "mythra.db"));
  expect(db.prepare("DELETE FROM meta WHERE key = 'firstRun'").run().changes).toBe(1);
  db.close();
  await engine.boot();

  expect((await settings(engine)).onboarding).toBeUndefined();
  await update(engine, { onboarding: { state: "active", step: "welcome" } });
  expect((await settings(engine)).onboarding).toBeUndefined();
});
