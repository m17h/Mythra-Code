// @vitest-environment happy-dom
// The model picker (decisions/0017). What would go wrong unseen: a star that also picks the model or
// closes the picker, a favorite its provider dropped that crashes the pane or can't be taken off, and
// a search where one provider's hundreds of models hide another's match.
import { type MythraClient, selectSettings } from "@mythra/client";
import { connectToFake, FakeEngine, makeSettings, waitFor } from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Model, Provider } from "../composer/binding.ts";
import { EngineContext } from "../data/hooks.ts";
import { ModelPopover } from "./ModelPopover.tsx";
import { SHOWN, searchRows } from "./rows.ts";

const provider = (id: string, displayName: string, status = "ready") =>
  ({
    ...{ id, displayName, status, minVersion: "1" },
    auth: { billing: "subscription", label: "Plan", fingerprint: id },
    capabilities: { permissionModes: [], efforts: null },
  }) as unknown as Provider;
const model = (on: string, id: string, label = id) => ({ id, provider: on, label }) as Model;

it("searches every provider: a long list hides no other match, and unusable ones come last", () => {
  const many = Array.from({ length: 300 }, (_, i) => model("openrouter", `v/mini-${i}`));
  const list = [
    provider("cursor", "Cursor", "signedOut"),
    provider("openrouter", "OpenRouter"),
    provider("codex", "Codex"),
  ];
  const models = new Map([
    ["cursor", [model("cursor", "mini")]],
    ["openrouter", many],
    ["codex", [model("codex", "gpt-mini", "GPT Mini"), model("codex", "gpt-big")]],
  ]);
  const found = searchRows("MINI", list, models);
  expect(found.total).toBe(302);
  expect(found.rows).toHaveLength(SHOWN + 2);
  expect(found.rows.slice(-2).map((r) => [r.key, r.why])).toEqual([
    ["codex:gpt-mini", undefined],
    ["cursor:mini", "Signed out"],
  ]);
  expect(searchRows("codex big", list, models).rows.map((r) => r.key)).toEqual(["codex:gpt-big"]);
});

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("stars without picking or closing, and lets go of a favorite its provider dropped", async () => {
  const gone = { provider: "claude", model: "opus-old" };
  const engine = new FakeEngine();
  engine.put("settings", makeSettings({ favoriteModels: [gone] }));
  engine.handle("settings.update", (args, ctx) => {
    ctx.update("settings", "_", args.patch as Record<string, unknown>);
    return {};
  });
  const client: MythraClient = connectToFake(engine).client;
  const onPick = vi.fn();
  await act(async () =>
    root.render(
      <EngineContext value={client}>
        <ModelPopover
          label="Model"
          opener={(props) => (
            <button {...props} id="chip">
              Model
            </button>
          )}
          providers={[provider("claude", "Claude Code")]}
          models={new Map([["claude", [model("claude", "opus"), model("claude", "haiku")]]])}
          value={{ provider: "claude", model: "opus" }}
          onPick={onPick}
        />
      </EngineContext>,
    ),
  );
  await act(() => waitFor(client, (s) => s.topics.get("settings")?.phase === "live"));
  const press = async (selector: string) => {
    const el = host.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`nothing matches ${selector}`);
    await act(async () => el.click());
  };
  const saved = (n: number) =>
    act(() => waitFor(client, (s) => selectSettings(s)?.favoriteModels?.length === n));

  await press("#chip");
  await press('[aria-label="Add haiku to favorites"]');
  await saved(2);
  expect(onPick).not.toHaveBeenCalled();

  await press('[role="tab"][aria-label="Favorites"]');
  const dropped = host.querySelector<HTMLElement>("[data-mp-main][aria-disabled]");
  expect(dropped?.textContent).toContain("Not offered right now");
  await act(async () => dropped?.click());
  expect(onPick).not.toHaveBeenCalled();

  await press('[aria-label="Remove opus-old from favorites"]');
  await saved(1);
  await press("[data-mp-main]");
  expect(onPick).toHaveBeenCalledWith({ provider: "claude", model: "haiku" });
  client.close();
});
