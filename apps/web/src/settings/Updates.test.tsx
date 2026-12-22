// @vitest-environment happy-dom
// Settings › Updates' real risks: a check that failed reading as "You have the latest version", a
// build that never updates itself (dev, beta) offering to, and an update of a program starting while
// agents work on it without asking, or at all when it would replace the files they run on.
import type { MythraClient } from "@mythra/client";
import { FakeEngine, waitFor } from "@mythra/client/test-support";
import type { ProgramUpdate } from "@mythra/protocol";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectWeb } from "../data/connect.ts";
import { EngineContext } from "../data/hooks.ts";
import { Updates } from "./Updates.tsx";

const shell = vi.hoisted(() => ({
  asked: [] as string[],
  answers: {} as Record<string, () => unknown>,
}));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (command: string) => {
    shell.asked.push(command);
    return shell.answers[command]?.() ?? null;
  },
}));

const PROGRAM: ProgramUpdate = {
  provider: "codex",
  name: "Codex",
  installed: "0.177.1",
  method: "npm",
  path: "/opt/codex",
  latest: "0.179.0",
  latestAt: "2026-12-22T09:00:00.000Z",
  newer: true,
  runnable: true,
  command: "npm install -g @openai/codex@latest",
  note: null,
  agents: "block",
  problem: null,
  run: null,
};

let root: Root;
let host: HTMLDivElement;
let engine: FakeEngine;
let client: MythraClient | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  shell.asked.length = 0;
  shell.answers = {};
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine({ capabilities: ["programUpdates"] });
  engine.handle("updates.check", () => ({}));
  engine.handle("updates.run", () => ({}));
});

afterEach(async () => {
  await act(async () => root.unmount());
  client?.close();
  client = undefined;
  host.remove();
  vi.unstubAllGlobals();
});

async function mount(program: Partial<ProgramUpdate> = {}) {
  engine.put("programUpdates", { checking: false, programs: [{ ...PROGRAM, ...program }] });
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
        <Updates />
      </EngineContext>,
    ),
  );
  await act(() => waitFor(c, (s) => s.entities.programUpdates.size > 0));
}

const press = (label: string) =>
  act(async () => {
    const all = [...document.querySelectorAll("button")];
    const b = all.find((x) => x.textContent?.trim().startsWith(label));
    if (!b) throw new Error(`No "${label}" button`);
    b.click();
    await new Promise((r) => setTimeout(r, 20));
  });
const runs = () => engine.requests.filter((r) => r.method === "updates.run");

it("never offers to update a build without an update feed, and still checks the programs", async () => {
  await mount();
  expect(host.textContent).toContain("This build doesn't update itself.");
  await press("Check for updates");
  expect(shell.asked).toEqual(["shell_updates"]);
  expect(engine.requests.some((r) => r.method === "updates.check")).toBe(true);
});

it("says why a check failed, and offers the version a later one finds", async () => {
  const why = "Couldn't check for updates. Check your connection and try again.";
  shell.answers.shell_updates = () => ({ current: "2.0.0", available: null });
  shell.answers.shell_check_for_updates = () => {
    throw why;
  };
  await mount({ newer: false });
  await press("Check for updates");
  expect(host.textContent).toContain(why);
  expect(host.textContent).not.toContain("latest version");

  shell.answers.shell_check_for_updates = () => ({ current: "2.0.0", available: null });
  await press("Check for updates");
  expect(host.textContent).toContain("You have the latest version.");
  expect(host.textContent).not.toContain(why);

  shell.answers.shell_check_for_updates = () => ({ current: "2.0.0", available: "2.0.1" });
  await press("Check for updates");
  expect(host.textContent).toContain("Version 2.0.1 is available.");
  await press("Update to 2.0.1");
  expect(shell.asked.at(-1)).toBe("shell_update");
});

it("asks before an update while agents work, and doesn't offer one that would break them", async () => {
  let running = 2;
  engine.handle("updates.agents", () => ({ running }));
  await mount({ agents: "finish" });
  await press("Update");
  expect(document.body.textContent).toContain("2 agents are working on it.");
  expect(runs()).toHaveLength(0);
  await press("Update now");
  expect(runs()).toHaveLength(1);

  await act(async () => engine.put("programUpdates", { checking: false, programs: [PROGRAM] }));
  await press("Update");
  expect(document.body.textContent).toContain("this update replaces its files");
  expect([...document.querySelectorAll("button")].map((b) => b.textContent)).not.toContain(
    "Update now",
  );
  await press("Close");
  running = 0;
  await press("Update");
  expect(runs()).toHaveLength(2);
});
