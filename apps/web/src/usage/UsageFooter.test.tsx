// @vitest-environment happy-dom
// A limit picked in a thread is for that thread (0019, G11): it stays under Settings, ends when the
// user goes to another thread, and never changes the pin the engine keeps.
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

it("keeps a limit picked in a thread until the user goes to another one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const engine = new FakeEngine({ capabilities: ["usage"] });
  engine.put("settings", makeSettings());
  for (const id of ["claude", "codex"]) engine.put("provider", provider(id));
  engine.put("providerLimit", limit("claude", 40));
  engine.put("providerLimit", limit("codex", 10));
  engine.put("thread", thread("thr_A", "claude"));
  engine.put("thread", thread("thr_B", "codex"));
  const patched = vi.fn(() => ({}));
  engine.handle("settings.update", patched);
  const { client } = connectToFake(engine);
  for (const id of ["thr_A", "thr_B"]) client.subscribe("thread", { threadId: id as never });

  const top = createRootRoute({
    component: () => <UsageFooter>{(f) => <button type="button">{f}</button>}</UsageFooter>,
  });
  const page = createRoute({
    getParentRoute: () => top,
    path: "/projects/$projectId/threads/$threadId",
  });
  const router = createRouter({
    routeTree: top.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/projects/p/threads/thr_A"] }),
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
    await act(async () => {
      const row = host.querySelector("button");
      if (row) vi.spyOn(row, "matches").mockReturnValue(true); // happy-dom has no :focus-visible
      row?.focus();
    });
    const line = [...document.querySelectorAll<HTMLElement>("[aria-label=Limits] button")].find(
      (b) => b.textContent?.includes("90% left"),
    );
    await act(async () => line?.click());
    await until("90% left");

    await go("/projects/p/threads/thr_A?settings=general");
    await until("60% left"); // off the thread: the tightest
    await go("/projects/p/threads/thr_A");
    await until("90% left");

    await go("/projects/p/threads/thr_B");
    await go("/projects/p/threads/thr_A");
    await until("60% left");
    expect(patched).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    client.close();
    host.remove();
    vi.unstubAllGlobals();
  }
});
