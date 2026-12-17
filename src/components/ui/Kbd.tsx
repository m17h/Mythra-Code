import { formatKeys, formatShortcut, type ShortcutId } from "../../lib/shortcuts";
import { cx } from "./cx";

/**
 * A key hint (02 P9.12). `inline` (default) is plain tertiary text for menus,
 * tooltips, buttons and rows; `boxed` is for legends only (palette footer,
 * shortcuts sheet, Settings copy). Pass `shortcut` (an id from
 * lib/shortcuts.ts), `keys` (["Mod","Shift","K"]) or plain `children`; the
 * platform formatter prints ⌘⇧K on macOS and Ctrl+Shift+K on Windows.
 */
export function Kbd({ shortcut, keys, children, variant = "inline", className }: {
  shortcut?: ShortcutId;
  keys?: readonly string[];
  children?: string;
  variant?: "inline" | "boxed";
  className?: string;
}) {
  const text = shortcut ? formatShortcut(shortcut) : keys ? formatKeys(keys) : children ?? "";
  if (!text) return null;
  return <kbd className={cx("ui-kbd", variant === "boxed" && "ui-kbd-boxed", className)}>{text}</kbd>;
}
