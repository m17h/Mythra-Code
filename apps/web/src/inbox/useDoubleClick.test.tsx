// @vitest-environment happy-dom
// A double click on a request in the Inbox allowed a command nobody had read. Its first half opened
// the request's card, which put "Allow once" under the pointer for its second half. On other rows the
// second half opened another task.
import {
  connectToFake,
  FakeEngine,
  makeDeskEntry,
  makeRequest,
  makeThread,
  waitFor,
} from "@mythra/client/test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { InboxPage } from "./InboxPage.tsx";

beforeEach(() => void vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => void vi.unstubAllGlobals());

it("a double click opens the row it began on, whatever it ends on", async () => {
  const engine = new FakeEngine();
  engine.handle("providers.models", () => ({ models: [] }));
  engine.handle("threads.list", () => ({ threads: [...engine.world.list("thread")] }));
  for (const n of ["1", "2", "3"]) {
    const threadId = `thr_${n}`;
    const refs = { requestId: `req_${n}` };
    engine.put("thread", makeThread({ id: threadId, title: `Task ${n}` }));
    engine.put("request", makeRequest({ id: refs.requestId, threadId }));
    engine.put("deskEntry", makeDeskEntry({ id: `ask:${n}`, threadId, refs }));
  }
  const { client } = connectToFake(engine);
  const history = createMemoryHistory({ initialEntries: ["/inbox"] });
  const router = createRouter({ routeTree: createRootRoute(), history });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <RouterContextProvider router={router}>
        <EngineContext value={client}>
          <InboxPage />
        </EngineContext>
      </RouterContextProvider>,
    );
  });
  await act(() => waitFor(client, (s) => s.topics.get("thread:thr_1")?.phase === "live"));

  const row = (n: string) => host.querySelector(`[id="inbox-row-ask:${n}"]`) as HTMLElement;
  const allow = () =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Allow once"));
  /** The half of a double click that ends on `on`, as the browser reports it. */
  const click = (on: Element | undefined, half: 1 | 2) =>
    act(async () => {
      const init = { bubbles: true, cancelable: true, detail: half };
      on?.dispatchEvent(new MouseEvent("click", init));
      if (half === 2) on?.dispatchEvent(new MouseEvent("dblclick", init));
    });

  await click(row("2"), 1);
  await act(() => waitFor(client, (s) => s.topics.get("thread:thr_2")?.phase === "live"));
  expect(row("2").contains(allow() ?? null)).toBe(true);
  expect(allow()?.disabled).toBe(false);
  await click(allow(), 2);
  expect(engine.requests.filter((r) => r.method === "request.answer")).toEqual([]);
  expect(history.location.pathname).toBe("/projects/prj_P1/threads/thr_2");

  await click(row("3"), 1);
  await click(row("1"), 2);
  expect(history.location.pathname).toBe("/projects/prj_P1/threads/thr_3");
  expect(row("3").getAttribute("aria-selected")).toBe("true");

  await act(async () => root.unmount());
  client.close();
  host.remove();
});
