// @vitest-environment happy-dom
// The sidebar as the inbox moves rows out of their projects, so the risk is a thread that's nowhere: each
// must have exactly one row, wherever its work stands, and off must leave the list as it always was.
import type { EntityOf, MythraClient } from "@mythra/client";
import {
  connectToFake,
  FakeEngine,
  makeDeskEntry,
  makeThread,
  waitFor,
} from "@mythra/client/test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { Sidebar } from "./Sidebar.tsx";
import { FrameProvider, useSidebarPref } from "./state.tsx";

const NAMES = ["Asks", "Broke", "Works", "Quiet"];
const entry = (name: string, o: object) =>
  makeDeskEntry({ id: `desk_${name}`, threadId: `thr_${name}`, title: name, ...o });
const asks = entry("Asks", { kind: "question", bucket: 1 });
const broke = entry("Broke", { kind: "finished", bucket: 2, outcome: "failed" });
const works = (name: string) => entry(name, { kind: "running", bucket: 4, detail: "" });

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;
let set: (on: boolean) => void;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // happy-dom has no animations; what glides isn't what's tested.
  Element.prototype.animate ??= () => ({ cancel() {} }) as Animation;
  Element.prototype.getAnimations ??= () => [];
  engine = new FakeEngine();
  const threads = NAMES.map((title) => makeThread({ id: `thr_${title}`, title }));
  engine.handle("threads.list", () => ({ threads }));
  engine.put("project", {
    ...{ id: "prj_P1", rev: 1, name: "acme", path: "C:/acme", hostId: engine.world.hostId },
    ...{ kind: "git", state: "ready", trusted: true, worktreeSetupCommand: null },
    createdAt: "2026-12-22T08:00:00.000Z",
  } as EntityOf<"project">);
  for (const e of [asks, broke, works("Works")]) engine.put("deskEntry", e);
  client = connectToFake(engine).client;
  const page = createRootRoute({
    component: () => {
      set = useSidebarPref("sidebarInbox")[1];
      return (
        <FrameProvider>
          <Sidebar />
        </FrameProvider>
      );
    },
  });
  const router = createRouter({ routeTree: page, history: createMemoryHistory() });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <RouterProvider router={router as never} />
      </EngineContext>,
    );
    await router.load();
  });
  await act(() => waitFor(client, (s) => s.topics.get("desk")?.phase === "live"));
  await until([], [...NAMES]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** The threads (and Working) with a row in one of the sidebar's lists. */
function rows(list: "Projects" | "Your inbox"): string[] {
  const text = [...host.querySelectorAll(`nav[aria-label="${list}"] [data-row]`)].map(
    (r) => r.textContent ?? "",
  );
  return text.flatMap((t) => [...NAMES, "Working"].find((n) => t.startsWith(n)) ?? []);
}
/** Waits for the two lists to hold just these. */
async function until(inbox: string[], projects: string[]) {
  const now = () => JSON.stringify([rows("Your inbox"), rows("Projects").sort()]);
  const wanted = JSON.stringify([inbox, projects.sort()]);
  while (now() !== wanted) await act(() => new Promise((r) => setTimeout(r, 5)));
}

it("gives each thread one row: what waits on top, what works folded, the rest in its project", async () => {
  await act(async () => set(true));
  await until(["Asks", "Broke", "Working"], ["Quiet"]);

  const fold = () =>
    act(async () =>
      [...host.querySelectorAll<HTMLElement>("[data-row]")]
        .find((r) => r.textContent?.startsWith("Working"))
        ?.click(),
    );
  await fold();
  await until(["Asks", "Broke", "Working", "Works"], ["Quiet"]);
  await fold();

  // Answered, so it works again; the other one was seen, on any page; and the third asks now.
  await act(async () => {
    engine.remove("deskEntry", asks.id);
    engine.put("deskEntry", works("Asks"));
    engine.remove("deskEntry", broke.id);
    engine.put("deskEntry", entry("Works", { kind: "approval", bucket: 1 }));
  });
  await until(["Works", "Working"], ["Broke", "Quiet"]);

  await act(async () => set(false));
  await until([], [...NAMES]);
});
