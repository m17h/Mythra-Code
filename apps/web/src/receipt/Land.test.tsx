// @vitest-environment happy-dom
// Land's dialog (decisions/0010). Guards the bugs that would land twice or hide why a way can't
// run: a double click on the start button sends one `land.start`, at the preview and thread
// revision on screen; a refusal shows the engine's reason and nothing is sent again on its own;
// with gh signed out the pull request choice is unavailable with gh's reason while merging stays
// open. Files in the attempt's folder that block it can be looked at again once the user moved them, and a
// pull request the browser can't open gives its link instead.
import type { MythraClient } from "@mythra/client";
import {
  connectToFake,
  FakeEngine,
  FakeRpcError,
  makeThread,
  waitFor,
} from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { until } from "../testing/until.ts";
import { LandDialog } from "./Land.tsx";
import { LandStatus } from "./LandStatus.tsx";
import { useLand } from "./useLand.ts";

const kept = makeThread({
  id: "thr_KEPT",
  rev: 7,
  review: "kept",
  keptCommit: "8c1e2d3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d",
});
const preview = (n: number) => ({
  previewId: `lp${n}`,
  threadId: kept.id,
  branch: "mythra/rate-limit",
  source: kept.keptCommit,
  target: "main",
  behind: 2,
  ahead: 1,
  patchStat: { files: 2, insertions: 14, deletions: 3, binary: 0 },
  conflicts: [],
  checks: ["Typecheck", "Unit tests"],
  merge: { available: true, reason: null },
  pr: {
    available: false,
    reason: "The GitHub CLI isn't signed in to github.com.",
    repo: "acme/web",
    remote: "origin",
    base: "main",
  },
  blocked: null,
  dirty: [],
});

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;
let previews = 0;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  engine = new FakeEngine();
  engine.put("thread", kept);
  previews = 0;
  engine.handle("land.preview", () => preview(++previews));
  client = connectToFake(engine).client;
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.close();
  host.remove();
  vi.unstubAllGlobals();
});

const button = (text: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes(text),
  );

/** The dialog as the Receipt opens it: the preview is asked for on the click that opens it. */
function Loader({ onClose }: { onClose: () => void }) {
  const h = useLand(kept);
  return (
    <>
      <button type="button" onClick={() => void h.load()}>
        load
      </button>
      <LandDialog thread={kept} h={h} open onClose={onClose} />
    </>
  );
}

async function showLoaded(onClose: () => void = () => {}) {
  await act(() => waitFor(client, (s) => s.connection.phase === "ready"));
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <Loader onClose={onClose} />
      </EngineContext>,
    );
  });
  await act(async () => button("load")?.click());
  await until(() => button("Merge into main")?.disabled === false);
}

it("sends one land.start for a double click, at the preview and revision on screen", async () => {
  const closed = vi.fn();
  engine.handle("land.start", () => ({ landId: "lnd_1" }));
  await showLoaded(closed);

  await act(async () => {
    button("Merge into main")?.click();
    button("Merge into main")?.click();
  });
  await until(() => closed.mock.calls.length > 0);
  const starts = engine.requests.filter((r) => r.method === "land.start");
  expect(starts).toHaveLength(1);
  expect(starts[0]?.params).toMatchObject({
    cmd: { expectRev: 7 },
    args: { threadId: kept.id, mode: "merge", target: "main", previewId: "lp1" },
  });
});

it("says why it was refused, looks again, and sends nothing more on its own", async () => {
  engine.handle("land.start", () => {
    throw new FakeRpcError("STALE_SOURCE", "main moved since this preview. Look again.");
  });
  await showLoaded();
  await act(async () => button("Merge into main")?.click());
  const starts = () => engine.requests.filter((r) => r.method === "land.start");
  await until(() => document.body.textContent?.includes("changed since this was shown") ?? false);
  // It looked again, so the next press is on what's there now, not on the preview already refused.
  await until(() => previews === 2 && button("Merge into main")?.disabled === false);
  expect(starts()).toHaveLength(1);
  await act(async () => button("Merge into main")?.click());
  await until(() => starts().length === 2);
  expect(starts()[1]?.params).toMatchObject({ args: { previewId: "lp2" } });
});

it("asks what to do with your own changes in the way, and sends the commit message you wrote", async () => {
  engine.handle("land.start", () => ({ landId: "lnd_1" }));
  engine.handle("land.preview", () => ({
    ...preview(1),
    mine: {
      files: [{ path: "src/invoice.ts", kind: "edited" }],
      commit: { available: true, reason: null },
      others: { count: 1, paths: ["README.md"] },
    },
  }));
  await showLoaded();
  expect(document.body.textContent).toContain("You changed a file this updates too");
  expect(document.body.textContent).toContain("(README.md) aren't touched");
  const mine = () => [...document.body.querySelectorAll<HTMLInputElement>("input[name=land-mine]")];
  expect(mine().map((r) => r.checked)).toEqual([true, false]);
  await act(async () => mine()[1]?.click());
  const text = document.body.querySelector<HTMLInputElement>("input:not([type=radio])");
  const type = async (value: string) =>
    act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      set?.call(text, value);
      text?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await type(" ");
  expect(button("Merge into main")?.disabled).toBe(true);
  await type("Round up");
  await act(async () => button("Merge into main")?.click());
  await until(() => engine.requests.some((r) => r.method === "land.start"));
  expect(engine.requests.find((r) => r.method === "land.start")?.params).toMatchObject({
    args: { mine: { as: "commit", message: "Round up" } },
  });
});

it("offers the pull request as unavailable with gh's reason, and merging stays open", async () => {
  await showLoaded();
  const radios = [...document.body.querySelectorAll<HTMLInputElement>("input[type=radio]")];
  expect(radios.map((r) => [r.checked, r.disabled])).toEqual([
    [true, false],
    [false, true],
  ]);
  expect(document.body.textContent).toContain("The GitHub CLI isn't signed in to github.com.");
  expect(document.body.textContent).toContain("Runs first: Typecheck, Unit tests.");
  expect(button("Merge into main")?.disabled).toBe(false);
});

it("looks again after the user stashed the files in the way, and then it can land", async () => {
  await showLoaded();
  engine.handle("land.preview", () => ({
    ...preview(2),
    blocked: "The attempt's folder has files that aren't in the kept commit.",
    dirty: ["a.txt", "b.txt", "c.txt", "d.txt"],
  }));
  await act(async () => button("load")?.click());
  await until(() => button("Look again") !== undefined);
  expect(button("Merge into main")?.disabled).toBe(true);
  expect(document.body.textContent).toContain("d.txt");
  engine.handle("land.preview", () => preview(3));
  await act(async () => button("Look again")?.click());
  await until(() => button("Merge into main")?.disabled === false);
  expect(button("Look again")).toBeUndefined();
});

it("says why the pull request didn't open in the browser, and gives its link to copy", async () => {
  const url = "https://github.com/acme/web/pull/4";
  const at = "2026-12-24T10:00:00.000Z";
  const thread = {
    ...kept,
    land: {
      id: "lnd_1",
      mode: "pr" as const,
      target: "main",
      state: "prOpen" as const,
      step: null,
      source: kept.keptCommit ?? "",
      pr: { state: "open" as const, repo: "acme/web", base: "main", number: 4, url },
      startedAt: at,
      updatedAt: at,
    },
  };
  engine.handle("host.openUrl", () => {
    throw new FakeRpcError("INVALID_STATE", "couldn't start rundll32.exe");
  });
  await act(() => waitFor(client, (s) => s.connection.phase === "ready"));
  await act(async () => {
    root.render(
      <EngineContext value={client}>
        <LandStatus thread={thread} />
      </EngineContext>,
    );
  });
  await act(async () => button("Open pull request")?.click());
  await until(() => document.body.querySelector("[role=alert]") !== null);
  expect(document.body.querySelector("[role=alert]")?.textContent).toContain("rundll32.exe");
  expect(document.body.textContent).toContain(url);
  expect(button("Copy link")).toBeDefined();

  engine.handle("host.openUrl", () => ({}));
  await act(async () => button("Open pull request")?.click());
  expect(document.body.querySelector("[role=alert]")).toBeNull();
});
