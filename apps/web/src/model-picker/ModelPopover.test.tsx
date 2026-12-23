// @vitest-environment happy-dom
// The model picker (decisions/0017). What would go wrong unseen: a star that also picks the model or
// closes the picker, a favorite its provider dropped that crashes the pane or can't be taken off, a
// search where one provider's hundreds of models hide another's match, a provider that isn't set up
// offered anyway, and an effort that closes the picker or a default that isn't kept.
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

it("searches every provider: a long list hides no other match", () => {
  const many = Array.from({ length: 300 }, (_, i) => model("openrouter", `v/mini-${i}`));
  const list = [provider("openrouter", "OpenRouter"), provider("codex", "Codex")];
  const models = new Map([
    ["openrouter", many],
    ["codex", [model("codex", "gpt-mini", "GPT Mini"), model("codex", "gpt-big")]],
  ]);
  const found = searchRows("MINI", list, models);
  expect(found.total).toBe(301);
  expect(found.rows).toHaveLength(SHOWN + 1);
  expect(found.rows.at(-1)?.key).toBe("codex:gpt-mini");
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

it("offers only providers that are set up, keeps a new order, and stays open for the effort", async () => {
  const fake = (id: string, displayName: string, status = "ready") => ({
    ...provider(id, displayName, status),
    isolated: false,
    capabilities: {
      ...{ steer: true, interrupt: true, resume: true, approvals: true, questions: true },
      ...{ images: true, permissionModes: [], efforts: ["low", "medium", "high"] },
      ...{ mythraTools: true, nativeSubagents: true, skills: "native" },
    },
  });
  const providers = [
    { ...fake("claude", "Claude Code"), version: "8.0.0" },
    fake("codex", "Codex"),
    fake("cursor", "Cursor", "notInstalled"),
  ];
  const models: Record<string, Model[]> = {
    claude: [
      { ...model("claude", "opus"), default: true },
      { ...model("claude", "claude-opus-9"), unlisted: true },
    ],
    codex: [model("codex", "gpt")],
    cursor: [model("cursor", "auto")],
  };
  const [cursor, opus, gpt] = [
    { provider: "cursor", model: "auto" },
    { provider: "claude", model: "opus" },
    { provider: "codex", model: "gpt" },
  ];
  const engine = new FakeEngine();
  for (const p of providers) engine.put("provider", p);
  engine.put("settings", makeSettings({ favoriteModels: [cursor, opus, gpt] }));
  engine.handle("providers.models", (args) => ({ models: models[String(args.provider)] ?? [] }));
  const patches: unknown[] = [];
  engine.handle("settings.update", (args, ctx) => {
    patches.push(args.patch);
    ctx.update("settings", "_", args.patch as Record<string, unknown>);
    return {};
  });
  const client: MythraClient = connectToFake(engine).client;
  const onEffort = vi.fn();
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
          providers={providers as unknown as Provider[]}
          models={new Map(Object.entries(models))}
          value={opus as { provider: string; model: string }}
          effort="medium"
          onEffort={onEffort}
          onPick={() => {}}
        />
      </EngineContext>,
    ),
  );
  await act(() => waitFor(client, (s) => s.topics.get("settings")?.phase === "live"));
  const $ = (selector: string) => host.querySelector<HTMLElement>(selector) as HTMLElement;
  await act(async () => $("#chip").click());
  await act(() => waitFor(client, (s) => s.topics.get("providers")?.phase === "live"));

  const tabs = [...host.querySelectorAll('[role="tab"]')].map((t) => t.getAttribute("aria-label"));
  expect(tabs).toEqual(["Favorites", "Claude Code", "Codex"]);
  const rows = () => [...host.querySelectorAll("[data-mp-list] [data-mp-main]")];
  const marked = () => rows().map((r) => r.textContent);
  // Cursor's favorite is first, but it can't run: the next one is the default.
  expect(marked()).toEqual(["opusClaude CodeDefault", "gptCodex"]);

  const key = { key: "ArrowUp", altKey: true, bubbles: true, cancelable: true };
  await act(async () => rows()[1]?.dispatchEvent(new KeyboardEvent("keydown", key)));
  await act(() => waitFor(client, (s) => selectSettings(s)?.favoriteModels?.[1]?.model === "gpt"));
  expect(patches).toEqual([{ favoriteModels: [cursor, gpt, opus] }]);
  expect(marked()).toEqual(["gptCodexDefault", "opusClaude Code"]);

  // A model the installed program runs but is too old to list can be picked, and its row says so.
  // Codex's favorite is the default, so nothing here is marked.
  await act(async () => $('[role="tab"][aria-label="Claude Code"]').click());
  expect(marked()).toEqual(["opus", "claude-opus-9Newer than Claude Code 8.0.0"]);

  await act(async () => $('[role="radio"][data-value="high"]').click());
  expect(onEffort).toHaveBeenCalledWith("high");
  const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  await act(async () => $('[role="radio"][data-value="low"]').dispatchEvent(menu));
  await act(() => waitFor(client, (s) => selectSettings(s)?.defaultEffort === "low"));
  expect(onEffort).toHaveBeenCalledTimes(1);
  expect($('[role="radio"][data-value="low"]').textContent).toBe("LowDefault");
  expect($("#chip").getAttribute("aria-expanded")).toBe("true");

  // With no favorite, the provider's own default is marked in its list.
  await act(async () => engine.put("settings", makeSettings({ rev: 99, favoriteModels: [] })));
  await act(() => waitFor(client, (s) => selectSettings(s)?.favoriteModels?.length === 0));
  expect(marked()[0]).toBe("opusDefault");
  client.close();
});
