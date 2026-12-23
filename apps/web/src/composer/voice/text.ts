// Small pure helpers for dictation: where the transcript goes, and the hold-to-talk key.

import { codeOf } from "../../ui/keys.ts";

/**
 * Puts `piece` in place of the selection [start, end) of `text`, with a space on either side when
 * it would otherwise run into a word. Returns the new text and where the caret goes.
 */
export function insertAt(text: string, start: number, end: number, piece: string) {
  const from = Math.max(0, Math.min(start, text.length));
  const to = Math.max(from, Math.min(end, text.length));
  const before = text.slice(0, from);
  const after = text.slice(to);
  const clean = piece.trim();
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^[\s.,;:!?)]/.test(after) ? " " : "";
  const inserted = `${lead}${clean}${trail}`;
  return { text: `${before}${inserted}${after}`, caret: from + lead.length + clean.length };
}

export interface KeyCombo {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** `KeyboardEvent.code` of the main key, e.g. "Space" or "KeyD". */
  code: string;
}

/** Ctrl+Space (keyboard.md › Global): hold to dictate. */
const DEFAULT_COMBO: KeyCombo = { ctrl: true, alt: false, shift: false, code: "Space" };

/**
 * Reads `settings.voice.pushToTalkKey` ("Ctrl+Space", "Ctrl+Shift+D", "Alt+F2"). Ctrl means ⌘ on
 * macOS, as everywhere in keyboard.md. Anything it can't read falls back to Ctrl+Space.
 */
export function parseCombo(spec: string | undefined): KeyCombo {
  if (!spec?.trim()) return DEFAULT_COMBO;
  const parts = spec.split("+").map((p) => p.trim().toLowerCase());
  const key = parts.pop();
  if (!key) return DEFAULT_COMBO;
  const code =
    key === "space"
      ? "Space"
      : /^[a-z]$/.test(key)
        ? `Key${key.toUpperCase()}`
        : /^[0-9]$/.test(key)
          ? `Digit${key}`
          : /^f([1-9]|1[0-2])$/.test(key)
            ? key.toUpperCase()
            : undefined;
  if (!code) return DEFAULT_COMBO;
  const mods = new Set(parts);
  const known = ["ctrl", "cmd", "alt", "option", "shift"];
  if ([...mods].some((m) => !known.includes(m))) return DEFAULT_COMBO;
  return {
    ctrl: mods.has("ctrl") || mods.has("cmd"),
    alt: mods.has("alt") || mods.has("option"),
    shift: mods.has("shift"),
    code,
  };
}

export function matchesCombo(
  event: Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  combo: KeyCombo,
) {
  return (
    codeOf(event) === combo.code &&
    (event.ctrlKey || event.metaKey) === combo.ctrl &&
    event.altKey === combo.alt &&
    event.shiftKey === combo.shift
  );
}

/** Whether a keyup ends the hold: the main key or one of its modifiers was let go. */
export function releasesCombo(event: Pick<KeyboardEvent, "code" | "key">, combo: KeyCombo) {
  if (codeOf(event) === combo.code) return true;
  if (combo.ctrl && (event.key === "Control" || event.key === "Meta")) return true;
  if (combo.alt && event.key === "Alt") return true;
  return combo.shift && event.key === "Shift";
}

/** The combo as keycaps for a tooltip ("Ctrl+Space"). */
export function comboLabel(combo: KeyCombo) {
  const key =
    combo.code === "Space" ? "Space" : combo.code.replace(/^Key/, "").replace(/^Digit/, "");
  return [combo.ctrl && "Ctrl", combo.alt && "Alt", combo.shift && "Shift", key]
    .filter(Boolean)
    .join("+");
}

/** "0:07", "1:42". */
export function clock(ms: number) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
