// quirk: PLATFORM-102
import { expect, it } from "vitest";
import { keycaps, matches } from "./keys.ts";

const press = (code: string, held: Partial<KeyboardEvent> = {}) =>
  ({
    code,
    key: "",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...held,
  }) as KeyboardEvent;

it("leaves a Mac's text fields and system their own keys", () => {
  // ⌥← moves by a word in a text field, so Back is ⌘[ there.
  const wordLeft = press("ArrowLeft", { altKey: true });
  expect(matches(wordLeft, "Alt+←", true)).toBe(false);
  expect(matches(wordLeft, "Alt+←", false)).toBe(true);
  expect(matches(press("BracketLeft", { metaKey: true }), "Alt+←", true)).toBe(true);
  // A terminal: ⌃` rather than ⌘`, which goes through an app's windows.
  expect(matches(press("Backquote", { ctrlKey: true }), "Ctrl+`", true)).toBe(true);
  expect(matches(press("Backquote", { metaKey: true }), "Ctrl+`", true)).toBe(false);
  expect(matches(press("KeyR", { metaKey: true, shiftKey: true }), "Shift+F5", true)).toBe(true);
  // ⌃C stays the shell's: only ⌘ is Ctrl.
  expect(matches(press("KeyC", { ctrlKey: true }), "Ctrl+C", true)).toBe(false);
  expect([keycaps("F5", true), keycaps("Ctrl+Space", true)]).toEqual([
    ["⌘", "R"],
    ["⌃", "Space"],
  ]);
});
