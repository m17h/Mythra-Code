// @vitest-environment happy-dom
// Ctrl+K answers only the request it was opened on, and never first in the list: when that one is
// answered elsewhere the Inbox selects the next, whose Allow must not appear under the cursor for a
// key already on its way down.

import { makeThread } from "@mythra/client/test-support";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { offerInbox } from "../inbox/current.ts";
import type { InboxRow } from "../inbox/order.ts";
import type { CardKeys } from "../inbox/RequestCard.tsx";
import { useInboxItems } from "./inbox.tsx";
import type { PaletteItem } from "./types.ts";

beforeEach(() => void vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => {
  offerInbox(null);
  vi.unstubAllGlobals();
});

let items: PaletteItem[];
function Items() {
  items = useInboxItems();
  return null;
}

it("answers the request it was opened on, never the next one, and not as its first row", async () => {
  const thread = makeThread({ id: "thr_A", title: "Queue entries survive a restart" });
  const row: InboxRow = {
    ...{ id: thread.id, section: "needs", title: thread.title, since: thread.updatedAt },
    ...{ thread, threadId: thread.id, projectId: thread.projectId, entry: undefined },
  };
  const allowed: string[] = [];
  const card = (id: string): CardKeys => ({
    id,
    about: `run ${id}`,
    allow: { label: "Allow once", run: () => allowed.push(id) },
  });
  let asked = card("req_1");
  offerInbox(() => ({
    row,
    pinned: false,
    card: () => asked,
    off: () => null,
    act: () => {},
    showKeys: () => {},
  }));
  const root = createRoot(document.createElement("div"));
  const draw = () => act(async () => root.render(<Items />));

  await draw();
  const at = items.findIndex((i) => i.label === "Allow once");
  expect(at).toBeGreaterThan(0);
  expect(items[at]?.sub).toBe("run req_1");
  items[at]?.primary.run();
  expect(allowed).toEqual(["req_1"]);

  asked = card("req_2");
  await draw();
  expect(items.map((i) => i.label)).not.toContain("Allow once");
  await act(async () => root.unmount());
});
