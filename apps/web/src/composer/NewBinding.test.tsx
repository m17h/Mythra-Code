// @vitest-environment happy-dom
// The chips of a new thread on their first frame. The engine takes a moment to list a provider's
// models and to read a project's config, and a second or more to find its providers after a start, so
// the chips flashed "Model" and "Unknown access" each time. And the other way: what's shown meanwhile
// must never be what a message is sent with, nor outlive a default changed since.
import type { EntityOf, MythraClient } from "@mythra/client";
import { connectToFake, FakeEngine, makeSettings, waitFor } from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { BindingChips, type NewBinding, useNewBinding } from "./NewBinding.tsx";

const project = { id: "prj_1", name: "acme" } as unknown as EntityOf<"project">;
const provider = {
  ...{ id: "claude", displayName: "Claude Code", logo: "claude", status: "ready", minVersion: "1" },
  auth: { billing: "subscription", label: "Plan", fingerprint: "f" },
  isolated: false,
  capabilities: {
    ...{ steer: true, interrupt: true, resume: true, approvals: true, questions: true },
    ...{ images: true, efforts: ["low", "medium", "high"], skills: "native" },
    ...{ mythraTools: true, nativeSubagents: true },
    permissionModes: [{ id: "default", label: "Default", level: "ask" }],
  },
};

let root: Root;
let host: HTMLDivElement;
let client: MythraClient;
let choice: NewBinding;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  client.close();
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function Chips() {
  choice = useNewBinding(project);
  return <BindingChips choice={choice} disabled={undefined} />;
}
/** Draws New thread and returns before the engine can answer anything: its first frame. */
function open() {
  root = createRoot(host);
  act(() =>
    root.render(
      <EngineContext value={client}>
        <Chips />
      </EngineContext>,
    ),
  );
}
const labels = () => [...host.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
const until = async (ok: () => boolean) => {
  while (!ok()) await act(() => new Promise((r) => setTimeout(r, 2)));
};
function engineWith(settings: Parameters<typeof makeSettings>[0]) {
  const engine = new FakeEngine();
  engine.put("settings", makeSettings(settings));
  const resolved = { effective: { roles: { main: {} } }, origins: {} };
  engine.handle("projectConfig.get", () => ({ resolved }));
  const models = [{ id: "opus", provider: "claude", label: "Opus 5.6", default: true }];
  engine.handle("providers.models", () => ({ models }));
  return engine;
}

it("names the model and access from the first frame, and sends nothing until they're read", async () => {
  const known = ["Model: Opus 5.6, Medium effort", "Access: Ask first"];
  const engine = engineWith({ defaultEffort: "medium" });
  engine.put("provider", provider);
  client = connectToFake(engine, { subscriptionGraceMs: 1000 }).client;
  open();
  expect(labels()).toEqual(["Model: not known yet", "Access: not known yet"]);
  expect(host.textContent).toBe("");
  await until(() => choice.binding !== null);
  expect(labels()).toEqual(known);

  // Another new thread in the same window: the project's config is read again before it can send.
  act(() => root.unmount());
  open();
  expect(labels()).toEqual(known);
  expect(choice.binding).toBeNull();
  await until(() => choice.binding !== null);
  act(() => root.unmount());
  client.close();

  // The app starts again, and the engine hasn't found its providers yet.
  client = connectToFake(engineWith({ defaultEffort: "medium" })).client;
  open();
  await act(() => waitFor(client, (s) => s.topics.get("settings")?.phase === "live"));
  await until(() => !choice.loading);
  expect(labels()).toEqual(known);
  expect(choice.binding).toBeNull();
  act(() => root.unmount());
  client.close();

  // The default was changed since: the old one isn't shown as if it still held.
  client = connectToFake(engineWith({ defaultEffort: "high" })).client;
  open();
  await until(() => !choice.loading);
  expect(labels()).toEqual(["Model: not known yet", "Access: not known yet"]);
  act(() => root.unmount());
});
