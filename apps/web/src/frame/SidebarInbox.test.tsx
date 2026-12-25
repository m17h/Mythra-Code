// @vitest-environment happy-dom
// The sidebar as the inbox moves rows out of their projects, so the risk is a thread that's nowhere: each
// must have exactly one row, wherever its work stands, and off must leave the list as it always was.
import type { EntityOf, MythraClient } from "@mythra/client";
import {
  connectToFake,
  FAKE_CAPABILITIES,
  FakeEngine,
  FakeRpcError,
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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { ToastProvider, ToastRegion } from "../ui/Toast.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { FrameProvider, useFrame, useSidebarPref } from "./state.tsx";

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

function Window() {
  return (
    <div ref={useFrame().root}>
      <Sidebar />
      <ToastRegion />
    </div>
  );
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Wide enough for the sidebar to be open, and so to take the focus.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1366);
  // happy-dom has no animations; what glides isn't what's tested.
  Element.prototype.animate ??= () => ({ cancel() {} }) as Animation;
  Element.prototype.getAnimations ??= () => [];
  engine = new FakeEngine({ capabilities: [...FAKE_CAPABILITIES, "cleanup"] });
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
        <ToastProvider>
          <FrameProvider>
            <Window />
          </FrameProvider>
        </ToastProvider>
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
  // Kept for the window's life, so also by the next test.
  await act(async () => set(false));
  await act(async () => root.unmount());
  client.close();
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

function button(name: string): HTMLElement {
  const all = [...document.querySelectorAll<HTMLElement>("button")];
  const found = all.find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}
const press = (name: string) => act(async () => button(name).click());

it("keeps a project folded, and gives the focus back, after Edit", async () => {
  await act(async () => set(true));
  await until(["Asks", "Broke", "Working"], ["Quiet"]);
  const project = () =>
    [...host.querySelectorAll<HTMLElement>("[data-row][aria-expanded]")].find((r) =>
      r.textContent?.includes("acme"),
    );
  await act(async () => project()?.click());
  await until(["Asks", "Broke", "Working"], []);

  await act(async () => button("Edit").focus());
  await press("Edit");
  expect(document.activeElement?.textContent).toBe("Select all");
  expect(rows("Your inbox")).toEqual([]);
  await act(async () => {
    const at = document.activeElement;
    at?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await until(["Asks", "Broke", "Working"], []);
  expect(project()?.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(button("Edit"));
});

it.each([
  ["running", "Stop its agent first."],
  ["terminalOpen", "Close its terminal first."],
  ["runLive", "Stop its Run first."],
])(
  "archives a thread at the last revision this window saw of it, and says why it can't: %s",
  async (state, why) => {
    engine.handle("thread.archive", () => {
      throw new FakeRpcError("INVALID_STATE", "not now", { state });
    });
    // Open for a while, where it changed; the list still has it as it was.
    const quiet = makeThread({ id: "thr_Quiet", title: "Quiet", rev: 1 });
    engine.put("thread", quiet);
    const open = client.subscribe("thread", { threadId: quiet.id });
    await act(() => waitFor(client, (s) => s.entities.thread.has(quiet.id)));
    await act(async () => engine.put("thread", { ...quiet, rev: 5 }));
    await act(() => waitFor(client, (s) => s.entities.thread.get(quiet.id)?.rev === 5));
    await act(async () => open.unsubscribe());
    await act(() => waitFor(client, (s) => !s.entities.thread.has(quiet.id)));

    await press("More for Quiet");
    await press("Archive");
    const said = () => host.querySelector('[role="status"]')?.textContent ?? "";
    while (!said()) await act(() => new Promise((r) => setTimeout(r, 5)));
    expect(said()).toContain(`Not archived. ${why}`);
    const sent = engine.requests.filter((r) => r.method === "thread.archive");
    expect(sent.map((r) => (r.params as { cmd: { expectRev?: number } }).cmd.expectRev)).toEqual([
      5,
    ]);
  },
);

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
