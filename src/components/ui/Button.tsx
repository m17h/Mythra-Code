import { isValidElement, type ButtonHTMLAttributes, type ReactNode, type Ref } from "react";
import { formatShortcut, type ShortcutId } from "../../lib/shortcuts";
import { cx } from "./cx";
import { ICON_PX, type IconComponent } from "./Icon";
import { PixelStatus } from "./PixelStatus";
import { Tooltip } from "./Tooltip";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-solid" | "inverse" | "link";
export type ControlSize = "sm" | "md" | "lg";

/** Class names custom themes already target, kept on the matching primitive. */
const COMPAT_CLASS: Partial<Record<ButtonVariant, string>> = {
  primary: "primary-button",
  secondary: "secondary-button",
  danger: "secondary-button",
};

const ICON_FOR_SIZE: Record<ControlSize, number> = { sm: ICON_PX.sm, md: ICON_PX.md, lg: ICON_PX.md };

function renderIcon(icon: IconComponent | ReactNode, size: number): ReactNode {
  if (icon == null || icon === false) return null;
  if (isValidElement(icon) || typeof icon !== "function" && typeof icon !== "object") return icon as ReactNode;
  const Glyph = icon as IconComponent;
  return <Glyph size={size} aria-hidden="true" />;
}

function shortcutText(shortcut: ShortcutId | string | undefined): string | undefined {
  if (!shortcut) return undefined;
  try { return formatShortcut(shortcut as ShortcutId) || shortcut; } catch { return shortcut; }
}

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  variant?: ButtonVariant;
  size?: ControlSize;
  /** Leading icon: a lucide component (sized for you) or any node. */
  icon?: IconComponent | ReactNode;
  iconAfter?: IconComponent | ReactNode;
  /** Printed after the label: a shortcut id from lib/shortcuts.ts or a formatted string. */
  shortcut?: ShortcutId | string;
  /** Keeps the label, swaps the leading icon for the working mark and sets aria-busy. */
  busy?: boolean;
  fullWidth?: boolean;
  /** `aria-pressed` for toggle buttons: pressed paints the selected state. */
  pressed?: boolean;
  ref?: Ref<HTMLButtonElement>;
  children?: ReactNode;
};

/**
 * The button (02 P9.1, 06 A.9). One primary per view region; secondary is the
 * default. Heights 24 / 28 / 32. Labels never wrap. `busy` never shows a
 * spinner: the leading icon becomes the dot-matrix working mark.
 */
export function Button({
  variant = "secondary",
  size = "md",
  icon,
  iconAfter,
  shortcut,
  busy = false,
  fullWidth = false,
  pressed,
  className,
  type = "button",
  disabled,
  children,
  ref,
  ...rest
}: ButtonProps) {
  const iconPx = ICON_FOR_SIZE[size];
  const keys = shortcutText(shortcut);
  return (
    <button
      ref={ref}
      type={type}
      className={cx("ui-button", `ui-button-${variant}`, `ui-button-${size}`, COMPAT_CLASS[variant], variant === "danger" && "danger", fullWidth && "ui-button-full", busy && "is-busy", className)}
      disabled={disabled}
      aria-busy={busy || undefined}
      aria-pressed={pressed}
      {...rest}
    >
      {busy ? <span className="ui-button-icon"><PixelStatus state="working" size="xs" tone="current" /></span> : icon ? <span className="ui-button-icon">{renderIcon(icon, iconPx)}</span> : null}
      {children != null && <span className="ui-button-label">{children}</span>}
      {keys && <kbd className="ui-kbd ui-button-kbd">{keys}</kbd>}
      {iconAfter && <span className="ui-button-icon ui-button-icon-after">{renderIcon(iconAfter, iconPx)}</span>}
    </button>
  );
}

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label"> & {
  /** Required: becomes aria-label and the tooltip text. */
  label: string;
  icon: IconComponent | ReactNode;
  variant?: "ghost" | "secondary";
  size?: ControlSize;
  shortcut?: ShortcutId | string;
  pressed?: boolean;
  busy?: boolean;
  /** Set false to skip the tooltip (for example inside a menu that already says it). */
  tooltip?: boolean;
  ref?: Ref<HTMLButtonElement>;
};

/**
 * Square icon-only button (02 P9.2): 24 (icon 14) / 28 (16) / 32 (16). The
 * label is required; it is the accessible name and the tooltip, with the
 * shortcut appended. Keeps the legacy `icon-button` class for themes.
 */
export function IconButton({ label, icon, variant = "ghost", size = "md", shortcut, pressed, busy = false, tooltip = true, className, type = "button", ref, ...rest }: IconButtonProps) {
  const keys = shortcutText(shortcut);
  const button = (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      aria-pressed={pressed}
      aria-busy={busy || undefined}
      className={cx("ui-icon-button", "icon-button", `ui-icon-button-${variant}`, `ui-icon-button-${size}`, className)}
      {...rest}
    >
      {busy ? <PixelStatus state="working" size="xs" tone="current" /> : renderIcon(icon, ICON_FOR_SIZE[size])}
    </button>
  );
  return tooltip ? <Tooltip content={label} shortcut={keys}>{button}</Tooltip> : button;
}
