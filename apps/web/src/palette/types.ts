import type { ReactNode } from "react";
import type { Mark, Rankable } from "./rank.ts";

/** The palette's groups, in the order they show with nothing typed (keyboard.md › Ctrl+K). */
export const GROUPS = [
  "Threads",
  "In conversations",
  "Agents",
  "Actions",
  "Projects",
  "Settings",
] as const;
type PaletteGroup = (typeof GROUPS)[number];

/** What Enter or Ctrl+Enter does on a row; the footer says it in these words. */
export interface PaletteCommand {
  label: string;
  run: () => void;
  /** Why it can't run now: the row is ghosted and the footer says why instead. */
  disabled?: string | undefined;
}

export interface PaletteItem extends Rankable {
  id: string;
  group: PaletteGroup;
  /** The status-glyph column: a state glyph, a 16 px icon or a project tile. */
  icon: ReactNode;
  /** The shortcut that does the same, from keyboard.md, shown as keycaps. */
  keys?: string | undefined;
  /** A message that was found: who said it, and the part with the words, shown under the label. */
  message?: { who: string; snippet: string; marks: readonly Mark[] } | undefined;
  /** On the right when there are no keys: an age, a state word. */
  meta?: string | undefined;
  /** Enter. */
  primary: PaletteCommand;
  /** Ctrl+Enter: the item's second action, when it has one. */
  second?: PaletteCommand | undefined;
}
