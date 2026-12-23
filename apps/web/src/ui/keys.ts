/**
 * Shortcuts are written the way keyboard.md writes them ("Ctrl+Shift+A", "Alt+←", "Ctrl+`"), and
 * this module is the one place that turns that into keycaps and key matching. Ctrl is ⌘ on macOS
 * and Alt is ⌥; nothing else in the UI checks the platform for keys.
 */
export const IS_MAC =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** The menu entry, and what a file link does, in this system's words. */
export const SHOW_IN_FILES = IS_MAC ? "Show in Finder" : "Show in File Explorer";

const MAC_CAPS: Record<string, string> = { Ctrl: "⌘", Alt: "⌥", Shift: "⇧", Backspace: "⌫" };

/** The keycaps for a shortcut on this platform: "Ctrl+Shift+A" → ["Ctrl", "Shift", "A"] or ["⌘", "⇧", "A"]. */
export function keycaps(shortcut: string, mac = IS_MAC): string[] {
  return shortcut.split("+").map((part, i, all) => {
    // "Ctrl++" style is never used; a trailing empty part means the key itself is "+".
    const key = part === "" && i === all.length - 1 ? "+" : part;
    return mac ? (MAC_CAPS[key] ?? key) : key;
  });
}

const CODE_FOR: Record<string, string> = {
  "`": "Backquote",
  ",": "Comma",
  ".": "Period",
  "←": "ArrowLeft",
  "→": "ArrowRight",
  "↑": "ArrowUp",
  "↓": "ArrowDown",
};

/**
 * The key an event is for, as its `code`. A key that a program sends (an on-screen keyboard, a macro or
 * remote-control tool) can come without one, and then its `key` says which it is.
 */
// quirk: PLATFORM-075
export function codeOf(e: Pick<KeyboardEvent, "code" | "key">): string {
  if (e.code) return e.code;
  if (e.key === " ") return "Space";
  if (/^[a-z]$/i.test(e.key)) return `Key${e.key.toUpperCase()}`;
  if (/^\d$/.test(e.key)) return `Digit${e.key}`;
  return CODE_FOR[e.key] ?? e.key;
}

/**
 * Does this key event press exactly this shortcut? Matches on `code` for punctuation, digits and
 * letters, so Ctrl+` and Ctrl+1 work on any keyboard layout, and on `key` for named keys.
 */
export function matches(e: KeyboardEvent, shortcut: string, mac = IS_MAC): boolean {
  const parts = shortcut.split("+");
  const key = parts.at(-1) ?? "";
  const want = new Set(parts.slice(0, -1));
  const ctrl = mac ? e.metaKey : e.ctrlKey;
  const other = mac ? e.ctrlKey : e.metaKey;
  if (ctrl !== want.has("Ctrl") || e.shiftKey !== want.has("Shift")) return false;
  if (e.altKey !== want.has("Alt") || other) return false;
  if (CODE_FOR[key]) return codeOf(e) === CODE_FOR[key];
  if (/^\d$/.test(key)) return codeOf(e) === `Digit${key}`;
  if (key.length === 1) return codeOf(e) === `Key${key.toUpperCase()}`;
  return e.key === key;
}

/** True while focus is in a field that owns typing (single-letter keys and Backspace stay its own). */
export function typingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLInputElement &&
      !["checkbox", "radio", "button", "submit", "range"].includes(target.type))
  );
}
