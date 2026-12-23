import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import styles from "./Button.module.css";
import { Icon, type IconName, Spinner } from "./Icon.tsx";
import { keycaps } from "./keys.ts";

/** Keycaps for a shortcut: Ctrl on Windows, ⌘ on macOS. */
export function Kbd({ keys, className }: { keys: string; className?: string | undefined }) {
  return (
    <span className={className ? `${styles.kbd} ${className}` : styles.kbd}>
      {keycaps(keys).map((k, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: keycaps never reorder
        <kbd key={i}>{k}</kbd>
      ))}
    </span>
  );
}

type Native = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">;

interface Props extends Native {
  size?: "sm" | "md" | "lg";
  /** The label stays; a spinner replaces the icon (primitives.md). */
  busy?: boolean;
  icon?: IconName;
  /** Tooltip text and the shortcut it shows (the tooltip layer reads data-tip / data-kbd). */
  tip?: string;
  kbd?: string;
  ref?: Ref<HTMLButtonElement>;
  children: ReactNode;
}

/** Destructive is red text, never a fill, so the key button (ink) can't be negative too. */
type ButtonProps = Props &
  ({ variant?: "default" | "ghost"; negative?: boolean } | { variant: "key"; negative?: never });

/** Labels say what happens ("Add project"), never "OK". One key button per group. */
export function Button({
  variant = "default",
  size = "md",
  negative,
  busy,
  icon,
  tip,
  kbd,
  className,
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  const cls = [
    styles.btn,
    variant !== "default" && styles[variant],
    size !== "md" && styles[size],
    negative && styles.negative,
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      type={type}
      className={cls}
      aria-busy={busy || undefined}
      data-tip={tip}
      data-kbd={kbd}
      {...rest}
    >
      {busy ? <Spinner size={12} /> : icon && <Icon name={icon} size={14} />}
      {children}
    </button>
  );
}

interface IconButtonProps extends Native {
  icon: IconName;
  /** The control's name: its aria-label and its tooltip. An icon never stands alone. */
  label: string;
  /** A different tooltip, when the name alone doesn't say enough. */
  tip?: string;
  kbd?: string;
  size?: "sm" | "md";
  pressed?: boolean;
  ref?: Ref<HTMLButtonElement>;
  children?: ReactNode;
}

export function IconButton({
  icon,
  label,
  tip,
  kbd,
  size = "md",
  pressed,
  className,
  children,
  type = "button",
  ...rest
}: IconButtonProps) {
  const cls = [styles.ib, size === "sm" && styles.ibSm, className].filter(Boolean).join(" ");
  return (
    <button
      type={type}
      className={cls}
      aria-label={label}
      aria-pressed={pressed}
      data-tip={tip ?? label}
      data-kbd={kbd}
      {...rest}
    >
      <Icon name={icon} size={size === "sm" ? 14 : 16} />
      {children}
    </button>
  );
}
