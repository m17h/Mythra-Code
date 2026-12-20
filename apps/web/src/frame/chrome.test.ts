// @vitest-environment happy-dom
// The app-drawn frame's real risks, on Windows only: a press on a control in a top bar starting a
// window drag, which swallows the click, so the toolbar's buttons stop working; and a click that
// asks for a drag without moving, after which Tauri ignores every drag (PLATFORM-031). Empty space
// must drag, and a double-click there maximizes, as on a native title bar.
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { dragAction, installWindowDrag } from "./chrome.ts";

const invoked: string[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (command: string) => {
    invoked.push(command);
    return Promise.resolve();
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

beforeAll(() => installWindowDrag());

afterEach(() => {
  document.body.innerHTML = "";
  invoked.length = 0;
});

function bar() {
  document.body.innerHTML = `
    <header data-window-drag>
      <span id="crumb">Project / <b id="title">Thread</b></span>
      <button id="button"><svg><path id="glyph" /></svg></button>
      <div role="tab" id="tab">Preview</div>
      <a href="#" id="link">Open</a>
      <input id="field" />
      <div data-no-drag id="own"><span id="inside">x</span></div>
    </header>
    <main id="content"><p id="text">Not a top bar</p></main>`;
  return (id: string) => document.getElementById(id);
}

it("drags from a top bar's empty space and text, and toggles on a double-click", () => {
  const $ = bar();
  expect(dragAction(document.querySelector("header"), 0, 1)).toBe("drag");
  expect(dragAction($("crumb"), 0, 1)).toBe("drag");
  expect(dragAction($("title"), 0, 1)).toBe("drag");
  expect(dragAction($("title"), 0, 2)).toBe("toggle");
});

it("leaves the controls in a top bar alone, down to a glyph inside a button", () => {
  const $ = bar();
  for (const id of ["button", "glyph", "tab", "link", "field", "own", "inside"]) {
    expect(dragAction($(id), 0, 1), id).toBeNull();
    expect(dragAction($(id), 0, 2), id).toBeNull();
  }
});

it("does nothing outside a top bar or with another button", () => {
  const $ = bar();
  expect(dragAction($("text"), 0, 1)).toBeNull();
  expect(dragAction($("crumb"), 2, 1)).toBeNull();
  expect(dragAction(null, 0, 1)).toBeNull();
});

it("asks for a drag only once the pointer moves, so a click never does (PLATFORM-031)", () => {
  const crumb = bar()("crumb");
  const fire = (type: string, init: MouseEventInit) =>
    crumb?.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init }));
  const at = { screenX: 100, screenY: 100 };

  fire("mousedown", { ...at, button: 0, detail: 1 });
  fire("mouseup", at);
  fire("mousemove", { screenX: 140, screenY: 100, buttons: 0 });
  expect(invoked).toEqual([]);

  fire("mousedown", { ...at, button: 0, detail: 1 });
  fire("mousemove", { screenX: 102, screenY: 101, buttons: 1 });
  expect(invoked).toEqual([]);
  fire("mousemove", { screenX: 100, screenY: 104, buttons: 1 });
  fire("mousemove", { screenX: 90, screenY: 110, buttons: 1 });
  expect(invoked).toEqual(["shell_window_start_drag"]);

  fire("mousedown", { ...at, button: 0, detail: 2 });
  expect(invoked).toEqual(["shell_window_start_drag", "shell_window_toggle_maximize"]);
});
