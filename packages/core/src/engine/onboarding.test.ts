// The first-run setup (settings.onboarding) is the engine's to start and to end: everyone gets it
// once, it goes on where it was after a restart, and finished is for good. Someone who used Mythra
// before it is marked as returning, for the "new Mythra Code" welcome.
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
  expect((await settings(engine)).onboarding).toEqual({
    state: "active",
    step: "welcome",
    returning: false,
  });

  await update(engine, { onboarding: { step: "project" } });
  await update(engine, { usage: { show: "used" } });
  await engine.crashAndRestart();
  expect((await settings(engine)).onboarding).toMatchObject({ state: "active", step: "project" });

  await update(engine, { onboarding: { state: "finished", step: "tour" } });
  await update(engine, { onboarding: { state: "active", step: "welcome" } });
  await engine.crashAndRestart();
  expect((await settings(engine)).onboarding).toMatchObject({ state: "finished", step: "tour" });
});

/** Restarts the engine on a data folder as an engine from before the setup left it. */
async function upgrade(engine: Harness) {
  await engine.engine.halt();
  const db = new DatabaseSync(join(engine.dataDir, "mythra.db"));
  expect(db.prepare("DELETE FROM meta WHERE key = 'firstRun'").run().changes).toBe(1);
  db.exec("UPDATE settings SET doc = json_remove(doc, '$.onboarding')");
  db.close();
  await engine.boot();
}

it.each([
  ["with settings saved", true],
  ["with no setting saved", false],
])("welcomes someone upgrading back, once: %s", async (_, saved) => {
  const engine = await Harness.start({ turns: [] });
  h = engine;
  if (saved) await update(engine, { usage: { show: "used" } });
  await upgrade(engine);
  const back = { state: "active", step: "welcome", returning: true };
  expect((await settings(engine)).onboarding).toEqual(back);

  await update(engine, { onboarding: { step: "agents" } });
  expect((await settings(engine)).onboarding).toEqual({ ...back, step: "agents" });
  await update(engine, { onboarding: { state: "finished", step: "tour" } });
  await engine.crashAndRestart();
  expect((await settings(engine)).onboarding?.state).toBe("finished");
});
