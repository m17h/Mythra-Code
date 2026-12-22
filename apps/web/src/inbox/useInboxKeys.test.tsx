// @vitest-environment happy-dom
// The Inbox hears its keys on the whole page, so the risk is taking one that isn't its own: a letter
// typed in a field, a key meant for the dialog on top, an answer to a request from a field beside it,
// from a key held down or from a second quick press (that one allowed a command nobody had read). And
// the order is saved behind the user's moves: the last one wins, and a save the engine refuses is
// said and never sent again.
import { type MythraClient, selectSettings } from "@mythra/client";
import {
  connectToFake,
  FakeEngine,
  FakeRpcError,
  makeSettings,
  waitFor,
} from "@mythra/client/test-support";
import type { InboxSettings } from "@mythra/protocol";
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { useInboxPrefs } from "./prefs.ts";
import type { Stop } from "./stops.ts";
import { useInboxKeys } from "./useInboxKeys.ts";
import { useSelection } from "./view.ts";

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
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const STOPS: Stop[] = [
  { id: "a", type: "row", section: "needs" },
  { id: "b", type: "row", section: "needs" },
];

function Page({ did, dialog }: { did: (what: string) => void; dialog: boolean }) {
  const page = useRef<HTMLDivElement>(null);
  useInboxKeys(page, {
    stops: STOPS,
    selected: "a",
    move: (id) => did(`to ${id}`),
    fold: () => did("fold"),
    isOpen: () => false,
    more: () => did("more"),
    act: (action) => did(action),
    card: () => ({
      ...{ id: "req_1", about: "" },
      allow: { label: "Allow once", run: () => did("allow") },
      deny: { label: "Deny", run: () => did("deny") },
    }),
    seen: () => true,
    help: () => did("help"),
  });
  return (
    <>
      <aside>
        <button type="button" id="nav" />
        <input id="rename" />
      </aside>
      <div ref={page}>
        <button type="button" id="button" />
        <input id="field" />
      </div>
      {dialog && (
        <div data-state="open">
          <div role="dialog" aria-modal="true">
            <button type="button" id="cancel" />
          </div>
        </div>
      )}
    </>
  );
}

const ctrl = (key: string) => ({ key, ctrlKey: true });
it.each<[string, string, KeyboardEventInit, string[]]>([
  ["a letter on the page", "body", { key: "e", code: "KeyE" }, ["archive"]],
  ["a letter in a field", "#field", { key: "e", code: "KeyE" }, []],
  ["an arrow in a field", "#field", { key: "ArrowDown" }, []],
  ["? in a field", "#field", { key: "?", shiftKey: true }, []],
  ["a letter from the sidebar", "#nav", { key: "e", code: "KeyE" }, []],
  ["J from the sidebar", "#nav", { key: "j" }, ["to b"]],
  ["a browser shortcut", "body", ctrl("e"), []],
  ["Enter on a button, its own", "#button", { key: "Enter" }, []],
  ["Enter on the page", "body", { key: "Enter" }, ["open"]],
  ["the answer from the page", "body", ctrl("Enter"), ["allow"]],
  ["the answer, held", "body", { ...ctrl("Enter"), repeat: true }, []],
  ["the answer from a field beside it", "#rename", ctrl("Enter"), []],
  ["deny while typing", "#field", ctrl("Backspace"), []],
  ["archive, held", "body", { key: "e", repeat: true }, []],
])("%s", async (_, from, init, expected) => {
  const did: string[] = [];
  await act(async () => root.render(<Page did={(w) => did.push(w)} dialog={false} />));
  const press = () => {
    const e = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
    document.querySelector(from)?.dispatchEvent(e);
    // A key it doesn't use stays the browser's.
    expect(e.defaultPrevented).toBe(expected.length > 0);
  };
  press();
  expect(did).toEqual(expected);

  // Nothing at all while a dialog is on top, wherever focus is.
  did.length = 0;
  await act(async () => root.render(<Page did={(w) => did.push(w)} dialog />));
  for (const on of [from, "#cancel"]) {
    const e = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
    document.querySelector(on)?.dispatchEvent(e);
  }
  expect(did).toEqual([]);
});

const ASKS = ["a", "b", "c", "d"].map((id): Stop => ({ id, type: "row", section: "needs" }));
const nothing = () => {};

/** Answering a request takes its row away, and the page selects the next. */
function Asks({ did }: { did: (what: string) => void }) {
  const page = useRef<HTMLDivElement>(null);
  const [stops, setStops] = useState(ASKS);
  const { id, move, seen } = useSelection(stops, true);
  const allow = () => {
    did(`allow ${id}`);
    setStops((s) => s.filter((x) => x.id !== id));
  };
  useInboxKeys(page, {
    ...{ stops, selected: id, move, seen, isOpen: () => false },
    ...{ fold: nothing, more: nothing, act: nothing, help: nothing },
    card: () => ({ id: `req_${id}`, about: "", allow: { label: "Allow once", run: allow } }),
  });
  return <div ref={page} />;
}

it("a second quick press isn't for the request that took the answered one's place", async () => {
  let now = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const did: string[] = [];
  await act(async () => root.render(<Asks did={(w) => did.push(w)} />));
  const press = async (later: number, init: KeyboardEventInit) => {
    now += later;
    const e = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
    await act(async () => void document.body.dispatchEvent(e));
  };
  await press(1_000, ctrl("Enter"));
  await press(150, ctrl("Enter"));
  expect(did).toEqual(["allow a"]);
  await press(500, ctrl("Enter"));
  expect(did).toEqual(["allow a", "allow b"]);
  // One the user goes to is answered at once.
  await press(50, { key: "j" });
  await press(50, ctrl("Enter"));
  expect(did).toEqual(["allow a", "allow b", "allow d"]);
});

let inbox: ReturnType<typeof useInboxPrefs>;
function Prefs() {
  inbox = useInboxPrefs();
  return inbox.error;
}

it("saves moves in turn, the last one wins, and never sends a refused one again", async () => {
  const engine = new FakeEngine();
  engine.put("settings", makeSettings());
  let refuse = false;
  engine.handle("settings.update", (args, ctx) => {
    if (refuse) throw new FakeRpcError("INVALID_STATE", "The settings file is read-only.");
    ctx.update("settings", "_", args.patch as Record<string, unknown>);
    return {};
  });
  const client: MythraClient = connectToFake(engine).client;
  await act(async () =>
    root.render(
      <EngineContext value={client}>
        <Prefs />
      </EngineContext>,
    ),
  );
  await act(() => waitFor(client, (s) => s.topics.get("settings")?.phase === "live"));
  const sent = () =>
    engine.requests
      .filter((r) => r.method === "settings.update")
      .map((r) => (r.params.args as { patch: { inbox: unknown } }).patch.inbox);
  const pins = (...pinned: string[]) => ({ pinned, order: [] }) as unknown as InboxSettings;

  await act(async () => {
    inbox.save(pins("thr_A"));
    inbox.save(pins("thr_A", "thr_B"));
    inbox.save(pins("thr_B"));
  });
  await act(() => waitFor(client, (s) => selectSettings(s)?.inbox?.pinned[0] === "thr_B"));
  expect(sent()).toEqual([pins("thr_A"), pins("thr_B")]);
  expect(inbox.prefs).toEqual(pins("thr_B"));

  refuse = true;
  await act(async () => inbox.save(pins()));
  while (!inbox.error) await act(async () => {});
  expect(inbox.error).toContain("read-only");
  expect(inbox.prefs).toEqual(pins("thr_B"));
  expect(sent()).toHaveLength(3);
  client.close();
});
