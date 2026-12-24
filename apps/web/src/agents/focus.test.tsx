// @vitest-environment happy-dom
// The line in the conversation is the one way from it to the agents it counts. The panel lists only what's
// at work now, so pressing "2 agents finished" on an earlier turn opened a panel that said there were none.
import { connectToFake, FakeEngine, makeChildTask, makeThread } from "@mythra/client/test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { AgentsPanel } from "../frame/AgentsPanel.tsx";
import { FrameProvider, useFrame } from "../frame/state.tsx";
import { AgentsRecord } from "../timeline/AgentsRecord.tsx";
import { Disclosure, TimelineContext, type TimelineEnv, Viewer } from "../timeline/context.ts";
import { useShowAgents } from "./focus.ts";
import type { Child } from "./model.ts";

beforeEach(() => void vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => void vi.unstubAllGlobals());

const thread = makeThread({ id: "thr_HERE" });
const child = (id: string, turn: string, status: string) =>
  makeChildTask({
    ...{ id: `dlg_${id}`, parentThreadId: thread.id, parentTurnId: turn, status },
    ...{ childThreadId: `thr_${id}`, title: `Agent ${id}` },
  }) as Child;
const earlier = [child("A", "trn_1", "completed"), child("B", "trn_1", "completed")];
const now = [child("C", "trn_2", "running")];

let toggle = () => {};
function Page() {
  toggle = useFrame().toggleAgents;
  const env: TimelineEnv = {
    ...{ threadId: thread.id, checkoutId: null, openUrl: () => {}, openLink: () => {} },
    ...{ disclosure: new Disclosure(), viewer: new Viewer() },
    showAgents: useShowAgents(thread.id),
  };
  return (
    <TimelineContext value={env}>
      <AgentsRecord rowKey="agents:trn_1" agents={earlier} />
      <AgentsRecord rowKey="agents:trn_2" agents={now} />
      <AgentsPanel />
    </TimelineContext>
  );
}

it("opens the Agents panel on the agents the pressed line counts, also ones finished long ago", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const engine = new FakeEngine();
  engine.put("thread", thread);
  for (const c of [...earlier, ...now]) engine.put("childTask", c);
  const { client } = connectToFake(engine);
  const base = createRootRoute();
  const page = createRoute({
    getParentRoute: () => base,
    path: "/threads/$threadId",
    component: () => (
      <FrameProvider>
        <Page />
      </FrameProvider>
    ),
  });
  const router = createRouter({
    routeTree: base.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [`/threads/${thread.id}`] }),
  });
  await act(async () =>
    root.render(
      <EngineContext value={client}>
        <RouterProvider router={router as never} />
      </EngineContext>,
    ),
  );
  const panel = host.querySelector<HTMLElement>("[data-agents-panel]");
  const press = (words: string) =>
    act(async () =>
      [...host.querySelectorAll("button")].find((b) => b.textContent === words)?.click(),
    );
  const focused = () => document.activeElement?.getAttribute("data-agent-row");

  expect(panel?.dataset.state).toBe("hidden");
  await press("1 agent working");
  expect(panel?.dataset.state).not.toBe("hidden");
  expect(focused()).toBe("thr_C");
  await press("2 agents finished");
  expect(panel?.dataset.state).not.toBe("hidden");
  expect(["thr_A", "thr_B"]).toContain(focused());
  // Hidden and shown again, it's the panel of what's at work.
  await act(async () => toggle());
  await act(async () => toggle());
  expect(panel?.querySelector('[data-agent-row="thr_A"]')).toBeNull();
  expect(panel?.querySelector('[data-agent-row="thr_C"]')).not.toBeNull();

  await act(async () => root.unmount());
  client.close();
  host.remove();
});
