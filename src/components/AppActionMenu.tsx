import "./git-workflow.css";
import { Fragment, useState, type ReactNode } from "react";
import { ChevronDown, Ellipsis } from "lucide-react";
import { Menu, MenuItem, MenuSeparator } from "./ui/Menu";
import { cx } from "./ui/cx";

export interface AppActionMenuItem {
  id: string;
  label: string;
  /** One short line under the label, for actions whose effect is not obvious. */
  description?: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  /** Hover/focus explanation — the reason, when the item is disabled. */
  title?: string;
  /** Current value, shown as trailing muted text on the same line ("Inherited"). */
  value?: string;
  /** Formatted key hint, right-aligned. */
  shortcut?: string;
  /** Starts a new group with a hairline above the item. */
  separatorBefore?: boolean;
  onSelect: () => void;
}

/**
 * A Mythra Code-owned menu of *actions*, drawn with the shared Menu primitive
 * (05 P14): anchored in the top layer, the shared keyboard contract, and
 * destructive items last, in red, after a separator.
 *
 * `AppSelectMenu` next door chooses one value out of a list and reports it
 * back; this one runs something. They are deliberately separate components:
 * a radio group and a command list have different roles, different keyboard
 * contracts, and conflating them produced menus that announced a "selected"
 * action that was merely the last one used.
 *
 * Native `<select>` and OS context menus are not an option anywhere in this
 * app — they hand the popup to macOS and break the shell's palettes, motion
 * and container-query sizing.
 */
export function AppActionMenu({
  label = "More",
  ariaLabel,
  items,
  disabled = false,
  compact = false,
  align = "end",
  icon,
  className,
  triggerTitle,
  descriptions = "inline",
}: {
  label?: string;
  ariaLabel?: string;
  items: AppActionMenuItem[];
  disabled?: boolean;
  /** Icon-only trigger, for rows that are already dense. */
  compact?: boolean;
  align?: "start" | "end";
  /** Leading trigger icon; the label then truncates instead of wrapping. */
  icon?: ReactNode;
  className?: string;
  /** Hover explanation for the trigger; icon-only triggers should always set it. */
  triggerTitle?: string;
  /** "tooltip" keeps every row one line tall and moves descriptions into the
   *  hover/focus title, for menus whose rows should share one height. */
  descriptions?: "inline" | "tooltip";
}) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  // Destructive actions always come last, after a separator.
  const ordered = [...items.filter((item) => !item.danger), ...items.filter((item) => item.danger)];

  return (
    <div className={cx("app-action-menu", open && "open", align === "start" && "align-start", className)}>
      <Menu
        label={ariaLabel ?? label}
        open={open}
        onOpenChange={setOpen}
        align={align}
        className={cx("app-action-menu-panel", descriptions === "tooltip" && "is-single-line")}
        trigger={(props) => (
          <button
            {...props}
            type="button"
            className={cx("app-action-trigger", compact && "compact")}
            aria-label={ariaLabel ?? label}
            title={triggerTitle}
            disabled={disabled}
          >
            {compact ? <Ellipsis size={14} aria-hidden="true" /> : <>{icon}{icon ? <span className="app-action-label">{label}</span> : label}<ChevronDown size={12} aria-hidden="true" /></>}
          </button>
        )}
      >
        {ordered.map((item, index) => {
          const previous = ordered[index - 1];
          const separated = index > 0 && (item.separatorBefore || (item.danger && !previous.danger));
          return (
            <Fragment key={item.id}>
              {separated && <MenuSeparator />}
              <MenuItem
                icon={item.icon}
                description={descriptions === "inline" ? item.description : undefined}
                value={item.value}
                shortcut={item.shortcut}
                danger={item.danger}
                disabled={item.disabled}
                reason={item.title}
                title={item.title ?? (descriptions === "tooltip" ? item.description : undefined)}
                // Closed before the action runs: several of these open a
                // confirmation dialog, and a menu still hanging over it is
                // both ugly and a way to double-fire the same command.
                onSelect={item.onSelect}
              >
                {item.label}
              </MenuItem>
            </Fragment>
          );
        })}
      </Menu>
    </div>
  );
}
