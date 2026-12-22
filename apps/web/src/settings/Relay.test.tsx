// @vitest-environment happy-dom
// Settings › Agent Relay offers the app only where there's no Relay at all. One that's here but broken
// (its settings can't be read, so the engine says "not configured") must show its problem, not a
// download. And the way to it has to open in the user's browser: a link in the app's window wouldn't.
import type { MythraClient } from "@mythra/client";
import { FakeEngine, waitFor } from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "../data/connect.ts";
import { EngineContext } from "../data/hooks.ts";
import type { RelayStatus } from "./data.ts";
import { Relay } from "./Relay.tsx";

const shell = vi.hoisted(() => ({ asked: [] as unknown[][] }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (...args: unknown[]) => {
    shell.asked.push(args);
    return null;
  },
}));

const NONE: RelayStatus = {
  configured: false,
  helperPresent: false,
  deployedSkills: 0,
  lastSync: null,
  agents: {},
  errors: [],
};

let client: MythraClient | undefined;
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
  client?.close();
  client = undefined;
  host.remove();
  shell.asked.length = 0;
  vi.unstubAllGlobals();
});

async function mount(status: RelayStatus) {
  const engine = new FakeEngine();
  engine.put("relayStatus", status);
  const c = connectWeb(
    async () => ({ ticket: engine.issueTicket(), wsUrl: "ws://127.0.0.1:5012/ws" }),
    {
      createSocket: engine.createSocket,
      backoff: { initialMs: 1, jitter: 0 },
      logger: { warn: () => {} },
    },
  );
  client = c;
  await act(async () =>
    root.render(
      <EngineContext value={c}>
        <Relay />
      </EngineContext>,
    ),
  );
  await act(() => waitFor(c, (s) => s.entities.relayStatus.size > 0));
}

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);

it("without Relay, says what it is and opens its page in the browser", async () => {
  await mount(NONE);
  await act(async () => button("What is Agent Relay?")?.click());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => button("Get Agent Relay at mythra.work")?.click());
  expect(shell.asked).toEqual([["shell_open_url", { url: "https://mythra.work/#agent-relay" }]]);
});

it.each([
  ["set up", { ...NONE, configured: true }, "Set up"],
  [
    "with settings that can't be read",
    { ...NONE, errors: ["Agent Relay's settings can't be read"] },
    "Agent Relay's settings can't be read",
  ],
  ["whose helper is here without settings", { ...NONE, helperPresent: true }, "Sync now"],
])("a Relay %s keeps its status", async (_, status, says) => {
  await mount(status);
  expect(host.textContent).toContain(says);
  expect(button("What is Agent Relay?")).toBeUndefined();
});
