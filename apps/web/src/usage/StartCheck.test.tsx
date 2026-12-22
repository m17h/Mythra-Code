// @vitest-environment happy-dom
// Nothing that costs more than it did a moment ago may start by itself (product.md §2.11): an extra
// attempt on an API key waits for the user's tick and then goes once, to the account it showed. A
// tick is for what was on screen: more runs, another model or a new reason ask again, and a sign-in
// with room asks nothing.
import type { MythraClient } from "@mythra/client";
import {
  connectToFake,
  FakeEngine,
  makeSettings,
  makeThread,
  TEST_TIME,
  waitFor,
} from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TryAnotherDialog } from "../attempts/TryAnotherDialog.tsx";
import { EngineContext, useProviders } from "../data/hooks.ts";
import { StartNotice, useStartGate } from "./StartCheck.tsx";

const auth = (billing: string) => ({ billing, label: billing, fingerprint: `fp-${billing}` });
const provider = (id: string, billing: string, extra: object = {}) => ({
  ...{ id, status: "ready", minVersion: "1.0.0", auth: auth(billing), isolated: false },
  capabilities: {
    ...{ steer: true, interrupt: true, resume: true, approvals: true, questions: true },
    ...{ images: true, efforts: [], mythraTools: true, nativeSubagents: true, skills: "native" },
    permissionModes: [{ id: "edit", label: "Edit", level: "autoEdit" }],
  },
  ...extra,
});
const account = (id: string, main: boolean) => ({
  ...{ id, name: id, main, default: main, status: "ready", auth: auth("subscription") },
});
const limit = (usedPercent: number, extra: object = {}) => ({
  ...{ provider: "claude", window: "5h", usedPercent, source: "provider", asOf: TEST_TIME },
  ...extra,
});
const source = makeThread({ id: "thr_SRC" });

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine({ capabilities: ["usage", "disk"] });
  engine.put("settings", makeSettings());
  engine.handle("providers.models", (args) => ({
    models: [{ id: "m1", provider: args.provider, label: "Model One", default: true }],
  }));
  client = connectToFake(engine).client;
  client.subscribe("providers");
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

const show = (node: React.ReactNode) =>
  act(async () => root.render(<EngineContext value={client}>{node}</EngineContext>));
const said = () => document.body.textContent ?? "";
const box = () => document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');
const button = (text: string) =>
  [...document.body.querySelectorAll("button")].find((b) => b.textContent === text);
/** Lets frames and effects run until `pred` holds; the test's own limit is the only clock. */
async function until(pred: () => boolean) {
  while (!pred()) await act(() => new Promise((r) => setTimeout(r, 0)));
}

it("starts an attempt on an API key only once that's agreed to", async () => {
  engine.put("provider", provider("claude", "subscription"));
  engine.put("provider", provider("codex", "apiKey"));
  engine.put("task", {
    ...{ id: source.taskId, rev: 3, projectId: source.projectId, title: "Fix it", state: "open" },
    ...{ baseSnapshotId: null, request: { itemId: "itm_1", text: "Fix it" }, createdAt: TEST_TIME },
  });
  engine.handle("attempt.tryAnother", () => ({ threadId: "thr_NEW", turnId: null }));
  const started = vi.fn();
  // The thread is on screen (subscribed) whenever this is open.
  engine.put("thread", source);
  client.subscribe("thread", { threadId: source.id });
  await act(() => waitFor(client, (s) => s.entities.thread.size === 1));
  await show(<TryAnotherDialog thread={source} open onClose={() => {}} onStarted={started} />);
  await until(() => said().includes("This run is billed to your API key"));

  const sent = () => engine.requests.filter((r) => r.method === "attempt.tryAnother");
  expect(button("Start attempt")?.disabled).toBe(true);
  await act(async () => button("Start attempt")?.click());
  expect(sent()).toHaveLength(0);

  await act(async () => box()?.click());
  await until(() => button("Start attempt")?.disabled === false);
  await act(async () => button("Start attempt")?.click());
  await until(() => started.mock.calls.length > 0);
  expect(started).toHaveBeenCalledWith("thr_NEW");
  // Once, on the provider shown and its default sign-in: nothing picked another.
  const binding = { provider: "codex", model: "m1", effort: null, permissionMode: "edit" };
  expect(sent().map((r) => r.params.args)).toEqual([{ sourceThreadId: source.id, binding }]);
});

function Probe({ runs, on, model = "m1" }: { runs: number; on?: string; model?: string }) {
  const claude = useProviders().providers.get("claude" as never);
  const gate = useStartGate({
    ...{ provider: claude, account: on, model, models: new Map(), projectId: "prj_P1", runs },
  });
  return (
    <>
      <StartNotice gate={gate} yes="Start it anyway" />
      <output>{gate.waits ? "waits" : "may start"}</output>
    </>
  );
}
const verdict = () => host.querySelector("output")?.textContent;

it("asks again for more runs, another model and a new reason, not on a sign-in with room", async () => {
  engine.put(
    "provider",
    provider("claude", "subscription", {
      accounts: [account("main", true), account("work", false)],
    }),
  );
  engine.put("providerLimit", limit(85));
  engine.put("providerLimit", limit(10, { account: "work" }));
  await show(<Probe runs={1} />);
  await until(() => said().includes("15% of the 5-hour limit is left"));
  expect(verdict()).toBe("waits");
  await act(async () => box()?.click());
  expect(verdict()).toBe("may start");

  // A figure that moved a little is still what was agreed to. Two runs, another model or a full
  // window aren't.
  await act(async () => engine.put("providerLimit", limit(86)));
  await until(() => said().includes("14% of the 5-hour limit is left"));
  expect(verdict()).toBe("may start");
  await show(<Probe runs={2} />);
  expect(verdict()).toBe("waits");
  await show(<Probe runs={1} model="m2" />);
  expect(verdict()).toBe("waits");
  await show(<Probe runs={1} />);
  await act(async () => engine.put("providerLimit", limit(100)));
  await until(() => said().includes("is used up"));
  expect(verdict()).toBe("waits");

  await show(<Probe runs={1} on="work" />);
  expect(box()).toBeNull();
  expect(verdict()).toBe("may start");
});

it("asks when the new worktrees would go over the disk budget", async () => {
  const GB = 1024 ** 3;
  engine.put("provider", provider("claude", "subscription"));
  engine.put("settings", makeSettings({ worktrees: { root: "C:\\mw", diskBudgetBytes: 10 * GB } }));
  engine.put("diskUsage", {
    ...{ worktrees: { count: 4, bytes: 8 * GB }, copies: { bytes: 0 }, snapshots: { bytes: 0 } },
    ...{ unmeasured: 0, atLeast: false, typicalBytes: 1.5 * GB, freeBytes: null },
    ...{ typical: [{ projectId: "prj_P1", bytes: 1.5 * GB }], measuring: false, measuredAt: null },
  });
  await show(<Probe runs={1} />);
  await act(() => waitFor(client, (s) => s.topics.get("disk")?.phase === "live"));
  expect(verdict()).toBe("may start");
  await show(<Probe runs={2} />);
  expect(verdict()).toBe("waits");
  expect(said()).toContain("This would take about 3 GB more");
});
