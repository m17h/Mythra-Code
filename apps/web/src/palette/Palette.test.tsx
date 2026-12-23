// @vitest-environment happy-dom
// The palette is modal: while it's open the app under it is inert and hears none of its keys (an
// Esc that also reached the frame would leave a sub-agent's thread), and closing gives focus back
// before the chosen item runs, so an item that moves focus (a layer, a page's field) keeps it.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FoundMessages } from "./messages.tsx";
import { PaletteView } from "./PaletteView.tsx";
import type { PaletteItem } from "./types.ts";

let host: HTMLDivElement;
let app: HTMLDivElement;
let opener: HTMLButtonElement;
let root: Root;
let behind: ReturnType<typeof vi.fn<(e: KeyboardEvent) => void>>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  app = document.createElement("div");
  opener = document.createElement("button");
  app.append(opener);
  host = document.createElement("div");
  document.body.append(app, host);
  root = createRoot(host);
  opener.focus();
  behind = vi.fn<(e: KeyboardEvent) => void>();
  document.addEventListener("keydown", behind);
});

afterEach(async () => {
  document.removeEventListener("keydown", behind);
  await act(async () => root.unmount());
  app.remove();
  host.remove();
  vi.unstubAllGlobals();
});

function action(label: string, more: Partial<PaletteItem> = {}): PaletteItem {
  return {
    id: label,
    group: "Actions",
    label,
    icon: null,
    suggested: true,
    primary: { label: "run", run: vi.fn() },
    ...more,
  };
}

function open(items: PaletteItem[], messages: FoundMessages | null = null) {
  let shown = true;
  const onClose = vi.fn(() => {
    shown = false;
    draw();
  });
  const draw = () =>
    root.render(
      <PaletteView
        open={shown}
        state={shown ? "open" : "closed"}
        appRoot={{ current: app }}
        onClose={onClose}
        items={items}
        messages={messages}
      />,
    );
  act(draw);
  const field = host.querySelector<HTMLInputElement>('[role="combobox"]');
  if (!field) throw new Error("no field");
  return { field, onClose };
}

function press(el: Element, key: string, init: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  });
}

const activeLabel = (field: HTMLInputElement) =>
  document.getElementById(field.getAttribute("aria-activedescendant") ?? "")?.textContent;

it("takes focus, and Esc gives it back with the app live again; nothing behind hears the Esc", () => {
  const { field, onClose } = open([action("New thread")]);
  expect(document.activeElement).toBe(field);
  expect(app.inert).toBe(true);

  press(field, "Escape");
  expect(onClose).toHaveBeenCalledOnce();
  expect(app.inert).toBe(false);
  expect(document.activeElement).toBe(opener);
  expect(behind).not.toHaveBeenCalled();
});

it("runs the row the keys moved to, focus back first; Ctrl+Enter runs its second action", () => {
  let focusWhenRun: Element | null = null;
  const second = vi.fn(() => {
    focusWhenRun = document.activeElement;
  });
  const first = action("New thread");
  const run = action("Run", { second: { label: "edit the commands", run: second } });
  const { field } = open([first, run]);
  expect(activeLabel(field)).toContain("New thread");

  press(field, "ArrowDown");
  expect(activeLabel(field)).toContain("Run");
  expect(host.textContent).toContain("edit the commands");

  press(field, "Enter", { ctrlKey: true });
  expect(second).toHaveBeenCalledOnce();
  expect(run.primary.run).not.toHaveBeenCalled();
  expect(first.primary.run).not.toHaveBeenCalled();
  expect(focusWhenRun).toBe(opener);
  expect(behind).not.toHaveBeenCalled();

  // A held Enter's repeats don't reach what got focus back, until the key comes up.
  press(opener, "Enter", { repeat: true });
  expect(behind).not.toHaveBeenCalled();
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }));
  });
  press(opener, "Enter");
  expect(behind).toHaveBeenCalledOnce();
});

it("doesn't run a row that can't run now", () => {
  const stop = action("Stop the run", {
    primary: { label: "stop", run: vi.fn(), disabled: "Waiting for the engine" },
  });
  const { field, onClose } = open([stop]);
  expect(host.textContent).toContain("Waiting for the engine");
  press(field, "Enter");
  expect(stop.primary.run).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it("shows titles and messages apart, each with its own answer, and the keys go through both", () => {
  const thread = action("Fix the router", { group: "Threads" });
  const message = action("Other work", {
    group: "In conversations",
    message: { who: "You", snippet: "why does the router fail", marks: [[13, 19]] },
  });
  const { field } = open([thread], { items: [message], more: 0, waiting: false });
  const type = (text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const sections = () => [...host.querySelectorAll('[role="group"]')].map((s) => s.textContent);
  type("router");
  expect(activeLabel(field)).toContain("Fix the router");
  press(field, "ArrowDown");
  expect(activeLabel(field)).toContain("You: why does the router fail");
  expect(host.querySelector("[data-message] mark")?.textContent).toBe("router");
  press(field, "Enter");
  expect(message.primary.run).toHaveBeenCalledOnce();

  type("zzz");
  expect(sections()[0]).toContain("No thread titles match.");
  expect(sections()[1]).toContain("why does the router fail");
});
