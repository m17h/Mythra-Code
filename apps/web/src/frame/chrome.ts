// The window's frame in the desktop app (layout.md › Platform). On Windows the page draws all of it; on
// macOS the system's buttons sit in the page's top bar. The shell says which before any script runs
// (`SHELL_CHROME_GLOBAL`); in a browser the frame is native and none of this runs. Window actions go through the shell's commands, like every other
// shell call (`SHELL_COMMANDS.window*`).
import {
  SHELL_CHROME_GLOBAL,
  SHELL_COMMANDS,
  SHELL_EVENTS,
  type ShellCaptionLayout,
  ShellWindowState,
} from "@mythra/protocol";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import { newValue, useValue } from "../data/value.ts";

/**
 * Who draws the frame: "app", the page does, caption buttons included; "mac", the system's buttons lie
 * over the page. Either way the page drags the window from its top bars. Null: the frame is native.
 */
export function appChrome(): "app" | "mac" | null {
  const chrome = isTauri() && (globalThis as Record<string, unknown>)[SHELL_CHROME_GLOBAL];
  return chrome === "app" || chrome === "mac" ? chrome : null;
}

export const minimize = () => void invoke(SHELL_COMMANDS.windowMinimize);
export const toggleMaximize = () => void invoke(SHELL_COMMANDS.windowToggleMaximize);
/** Like any other close: quit, or hide to the tray when the user chose that. */
export const close = () => void invoke(SHELL_COMMANDS.windowClose);

const state = newValue<ShellWindowState>({
  maximized: false,
  fullscreen: false,
  maximizeHover: false,
  maximizePressed: false,
  shown: true,
  // Until the shell has said: a window that never hears from it isn't held back.
  inFront: true,
});

/** Follows the shell's window state: maximized, the pointer on the maximize button, and shown. */
export async function followWindow(): Promise<void> {
  let heard = false;
  await listen<unknown>(SHELL_EVENTS.window, (e) => {
    const next = ShellWindowState.safeParse(e.payload);
    if (!next.success) return;
    heard = true;
    state.set(next.data);
  });
  // Every change comes as an event; this is for a window that hasn't changed yet.
  const first = ShellWindowState.safeParse(await invoke(SHELL_COMMANDS.windowState));
  if (first.success && !heard) state.set(first.data);
}

export const windowState = state.get;
export const onWindowState = state.subscribe;
export const useWindowState = () => useValue(state);

/** The window is the active one: the caption glyphs dim when it isn't, as native ones do. */
export function useWindowActive(): boolean {
  return useSyncExternalStore(
    (l) => {
      addEventListener("focus", l);
      addEventListener("blur", l);
      return () => {
        removeEventListener("focus", l);
        removeEventListener("blur", l);
      };
    },
    () => document.hasFocus(),
  );
}

/** Marks a top bar: its empty space drags the window, and a double-click there maximizes it. */
const DRAG_ATTR = "data-window-drag";

/** What stays a control inside a top bar; `data-no-drag` marks anything else. */
const CONTROL = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "label",
  "summary",
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
  ...["button", "link", "menuitem", "tab", "checkbox", "radio", "switch", "option"].map(
    (r) => `[role="${r}"]`,
  ),
  ...["slider", "textbox", "separator"].map((r) => `[role="${r}"]`),
  "[data-no-drag]",
].join(",");

/**
 * What a mouse press does to the window: a left press in a top bar's empty space drags it, a
 * double-click there maximizes or restores it, and anywhere else, or on a control, nothing.
 */
export function dragAction(
  target: Element | null,
  button: number,
  clicks: number,
): "drag" | "toggle" | null {
  const bar = button === 0 ? target?.closest(`[${DRAG_ATTR}]`) : null;
  if (!target || !bar) return null;
  const control = target.closest(CONTROL);
  if (control && bar.contains(control)) return null;
  return clicks === 2 ? "toggle" : "drag";
}

/** How far a press in a top bar moves before it drags the window: Windows' own threshold. */
const DRAG_SLOP = 4;

/**
 * Drags the window from every top bar marked `data-window-drag`, once the pointer moves: after a
 * press that ends where it began, Tauri would ignore every later drag.
 */
export function installWindowDrag(): void {
  // quirk: PLATFORM-031
  let press: { x: number; y: number } | null = null;
  document.addEventListener("mousedown", (e) => {
    press = null;
    const action = dragAction(e.target instanceof Element ? e.target : null, e.button, e.detail);
    if (!action) return;
    // No text selection and no focus change: the press belongs to the window.
    e.preventDefault();
    if (action === "toggle") toggleMaximize();
    else press = { x: e.screenX, y: e.screenY };
  });
  document.addEventListener("mousemove", (e) => {
    if (!press) return;
    if (!(e.buttons & 1)) press = null;
    else if (Math.max(Math.abs(e.screenX - press.x), Math.abs(e.screenY - press.y)) >= DRAG_SLOP) {
      press = null;
      void invoke(SHELL_COMMANDS.windowStartDrag);
    }
  });
  document.addEventListener("mouseup", () => {
    press = null;
  });
}

/**
 * Tells the shell where the maximize button is, now and whenever its box changes, so Windows 11's
 * Snap Layouts open over it. Assumes the web view isn't zoomed (CSS px times the window's scale
 * are device px); Tauri keeps WebView2's zoom keys off. Returns the cleanup.
 */
export function reportCaption(maximize: HTMLElement): () => void {
  const send = (layout: ShellCaptionLayout) => void invoke(SHELL_COMMANDS.windowCaption, layout);
  const update = () => {
    const r = maximize.getBoundingClientRect();
    const shown = r.width > 0 && r.height > 0;
    const right = Math.max(0, document.documentElement.clientWidth - r.right);
    send({
      maximize: shown ? { right, top: Math.max(0, r.top), width: r.width, height: r.height } : null,
    });
  };
  const watch = new ResizeObserver(update);
  watch.observe(maximize);
  return () => {
    watch.disconnect();
    send({ maximize: null });
  };
}
