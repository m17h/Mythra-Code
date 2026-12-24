// @vitest-environment happy-dom
// A row opens its thread on a click, which marks it as seen, and React hands it the clicks in its ⋯ menu
// too, wherever that lies on the page. One that misses the menu's items must do nothing.
import { makeDeskEntry } from "@mythra/client/test-support";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { type RowContext, Section } from "./InboxList.tsx";

it("doesn't open the thread on a click between the items of its menu", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const done = vi.fn();
  const row = makeDeskEntry({ id: "desk_1", threadId: "thr_1", kind: "finished", bucket: 3 });
  const ctx = {
    ...{ selected: null, now: 0, note: null, held: {}, projectName: () => "acme" },
    ...{ message: () => null, live: () => true, select: () => {}, off: () => null, act: done },
  } as unknown as RowContext;
  await act(async () =>
    root.render(<Section kind="finished" title="Finished" rows={[row]} ctx={ctx} />),
  );
  const click = (selector: string) =>
    act(async () => document.querySelector<HTMLElement>(selector)?.click());

  await click('[aria-label="Actions"]');
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  await click('[role="separator"]');
  expect(done).not.toHaveBeenCalled();
  await click('[role="option"]');
  expect(done).toHaveBeenCalledWith(row, "open");
  await act(async () => root.unmount());
  host.remove();
});
