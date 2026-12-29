// @vitest-environment happy-dom
// What the row follows (0025). It showed the provider of a sub-agent that was open, and a sub-agent's page
// opened directly has no parent on screen to follow: the row has to ask for it. Switching off keeps what
// the row shows at that moment, also after the user goes elsewhere.
import {
  connectToFake,
  FakeEngine,
  makeSettings,
  makeThread,
  TEST_TIME,
} from "@mythra/client/test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { UsageFooter } from "./UsageFooter.tsx";

const auth = { billing: "subscription", label: "Plan", fingerprint: "fp" };
const provider = (id: string) => ({
  ...{ id, status: "ready", minVersion: "1.0.0", auth, isolated: false },
  capabilities: {
    ...{ steer: true, interrupt: true, resume: true, approvals: true, questions: true },
    ...{ images: true, efforts: [], mythraTools: true, nativeSubagents: true, skills: "native" },
    permissionModes: [{ id: "edit", label: "Edit", level: "autoEdit" }],
  },
});
const limit = (id: string, usedPercent: number) => ({
  ...{ provider: id, window: "5h", usedPercent, source: "provider", asOf: TEST_TIME },
});
const thread = (id: string, on: string) => {
  const t = makeThread({ id: id as never });
  return { ...t, binding: { ...t.binding, provider: on, billing: "subscription" } } as typeof t;
};

it("follows the parent of a sub-agent opened on its own, and stays put once switched off", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const engine = new FakeEngine({ capabilities: ["usage"] });
  engine.put("settings", makeSettings());
  for (const id of ["claude", "codex"]) engine.put("provider", provider(id));
  engine.put("providerLimit", limit("claude", 40));
  engine.put("providerLimit", limit("codex", 10));
  engine.put("thread", thread("thr_A", "claude"));
  engine.put("thread", thread("thr_B", "codex"));
  const lineage = { kind: "child", parentThreadId: "thr_A", childTaskId: "chd_1" };
  engine.put("thread", { ...thread("thr_sub", "codex"), lineage } as never);
  const patched = vi.fn((_: unknown) => ({}));
  engine.handle("settings.update", patched);
  const { client } = connectToFake(engine);
  // The pages open their own thread, never the sub-agent's parent.
  for (const id of ["thr_sub", "thr_B"]) client.subscribe("thread", { threadId: id as never });

  const top = createRootRoute({
    component: () => <UsageFooter>{(f) => <button type="button">{f}</button>}</UsageFooter>,
  });
  const page = createRoute({
    getParentRoute: () => top,
    path: "/projects/$projectId/threads/$threadId",
  });
  const router = createRouter({
    routeTree: top.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/projects/p/threads/thr_sub"] }),
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const until = async (text: string) => {
    while (!host.textContent?.includes(text)) await act(() => new Promise((r) => setTimeout(r, 0)));
  };
  const go = (path: string) => act(async () => router.history.push(path));
  try {
    await act(async () =>
      root.render(
        <EngineContext value={client}>
          <RouterProvider router={router as never} />
        </EngineContext>,
      ),
    );
    await until("60% left");
    await go("/projects/p/threads/thr_B");
    await until("90% left");
    await act(async () => {
      const row = host.querySelector("button");
      if (row) vi.spyOn(row, "matches").mockReturnValue(true); // happy-dom has no :focus-visible
      row?.focus();
    });
    await act(async () => document.querySelector<HTMLElement>("[role=switch]")?.click());
    expect(patched.mock.calls[0]?.[0]).toEqual({ patch: { usage: { pinned: "codex:5h" } } });
    await act(async () => {
      engine.put("settings", makeSettings({ usage: { show: "remaining", pinned: "codex:5h" } }));
    });
    await go("/projects/p/threads/thr_sub");
    await until("90% left");
    expect(host.textContent).not.toContain("60% left");
  } finally {
    await act(async () => root.unmount());
    client.close();
    host.remove();
    vi.unstubAllGlobals();
  }
});
