// Starred models (decisions/0017) are the engine's: they have to survive a restart and any other
// settings change, in the order the user put them, and one its provider doesn't offer (any more) is
// kept, never refused. The default effort for new threads is kept the same way.
import type { Settings } from "@mythra/protocol";
import { afterEach, expect, it } from "vitest";
import { Harness } from "./testing/harness.ts";

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

it("keeps starred models through other changes and a restart, also ones no provider offers", async () => {
  const engine = await Harness.start({ turns: [] });
  h = engine;
  const settings = async () => (await engine.snapshot<{ settings: Settings }>("settings")).settings;
  const update = async (patch: object) =>
    engine.ok("settings.update", { patch }, { expectRev: (await settings()).rev });

  const starred = [
    { provider: "codex", model: "retired-model" },
    { provider: "claude", model: "opus" },
  ];
  await update({ favoriteModels: [...starred].reverse() });
  await update({ defaultEffort: "high" });
  // Reordered.
  await update({ favoriteModels: starred });
  await update({ usage: { show: "used" } });
  expect((await settings()).favoriteModels).toEqual(starred);

  await engine.crashAndRestart();
  expect((await settings()).favoriteModels).toEqual(starred);
  expect((await settings()).defaultEffort).toBe("high");

  await update({ favoriteModels: [] });
  expect((await settings()).favoriteModels).toEqual([]);
});
