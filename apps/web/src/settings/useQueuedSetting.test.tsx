// @vitest-environment happy-dom
// A setting changed in quick moves (starred models) is saved behind them: the last one wins, and a save
// the engine refuses is said and never sent again.
import { type MythraClient, selectSettings } from "@mythra/client";
import {
  connectToFake,
  FakeEngine,
  FakeRpcError,
  makeSettings,
  waitFor,
} from "@mythra/client/test-support";
import type { FavoriteModel } from "@mythra/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { type QueuedSetting, useQueuedSetting } from "./useQueuedSetting.ts";

type Models = FavoriteModel[];

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

let setting: QueuedSetting<Models>;
function Setting() {
  setting = useQueuedSetting<Models>(
    (s) => (s?.favoriteModels ?? []) as Models,
    (favoriteModels) => ({ favoriteModels }),
  );
  return setting.error;
}

it("saves changes in turn, the last one wins, and never sends a refused one again", async () => {
  const engine = new FakeEngine();
  engine.put("settings", makeSettings());
  let refuse = false;
  engine.handle("settings.update", (args, ctx) => {
    if (refuse) throw new FakeRpcError("INVALID_STATE", "The settings file is read-only.");
    ctx.update("settings", "_", args.patch as Record<string, unknown>);
    return {};
  });
  const client: MythraClient = connectToFake(engine).client;
  await act(async () =>
    root.render(
      <EngineContext value={client}>
        <Setting />
      </EngineContext>,
    ),
  );
  await act(() => waitFor(client, (s) => s.topics.get("settings")?.phase === "live"));
  const sent = () =>
    engine.requests
      .filter((r) => r.method === "settings.update")
      .map((r) => (r.params.args as { patch: { favoriteModels: unknown } }).patch.favoriteModels);
  const models = (...ids: string[]): Models => ids.map((model) => ({ provider: "claude", model }));

  await act(async () => {
    setting.save(models("a"));
    setting.save(models("a", "b"));
    setting.save(models("b"));
  });
  await act(() => waitFor(client, (s) => selectSettings(s)?.favoriteModels?.[0]?.model === "b"));
  expect(sent()).toEqual([models("a"), models("b")]);
  expect(setting.value).toEqual(models("b"));

  refuse = true;
  await act(async () => setting.save(models()));
  while (!setting.error) await act(async () => {});
  expect(setting.error).toContain("read-only");
  expect(setting.value).toEqual(models("b"));
  expect(sent()).toHaveLength(3);
  client.close();
});
