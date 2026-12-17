import { type ComponentType, type KeyboardEvent, type ReactNode } from "react";
import { EmptyState as BaseEmptyState } from "./EmptyState";
import { Info } from "lucide-react";
import { InfoPopover } from "./InfoPopover";

/**
 * Small shared pieces for Settings rows, so every pane says the same thing
 * the same way.
 *
 * Settings saves as you go, so nothing here marks a control as "instant":
 * every control is.
 */

/** The one on/off control, shared app-wide (src/components/Switch.tsx). */
export { Switch } from "./Switch";

/** The longer explanation for a row, behind a small info button. */
export function SettingInfo({ label, children }: { label: string; children: ReactNode }) {
  return <InfoPopover label={label} className="set-info" triggerClassName="set-info-trigger" trigger={<Info size={14} aria-hidden="true" />}>
    <div className="set-info-body">{children}</div>
  </InfoPopover>;
}

/**
 * Arrow-key movement for a choose-one group (`role="radiogroup"` with
 * `role="radio"` children, or a `role="tablist"` of tabs). Put it on the
 * group's onKeyDown and give only the selected item `tabIndex={0}`:
 * ←/→/↑/↓ move and select, Home/End jump to the ends, like native radios.
 */
export function rovingChoiceKeyDown(event: KeyboardEvent<HTMLElement>): void {
  const { key } = event;
  if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(key)) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"]')]
    .filter((item) => !item.hasAttribute("disabled") && item.closest('[role="radiogroup"], [role="tablist"]') === event.currentTarget);
  const index = items.indexOf(document.activeElement as HTMLElement);
  if (index < 0 || !items.length) return;
  event.preventDefault();
  const next = key === "Home" ? 0
    : key === "End" ? items.length - 1
      : (index + (key === "ArrowRight" || key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  items[next]!.focus();
  items[next]!.click();
}

/**
 * The app's one empty state (src/components/EmptyState.tsx), laid out for
 * Settings lists: icon, title and one line of help on the left, an optional
 * action on the right, on a plain card. `inline` sits inside a card that
 * already has a surface. Never a dashed box.
 */
export function EmptyState({ icon, title, detail, action, inline = false }: {
  icon?: ComponentType<{ size?: number | string; "aria-hidden"?: boolean | "true" | "false" }>;
  title: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
  inline?: boolean;
}) {
  return <BaseEmptyState
    variant={inline ? "inline" : "compact"}
    className={`set-empty${inline ? " inline" : ""}${icon ? "" : " no-icon"}`}
    icon={icon}
    title={title}
    text={detail}
  >{action && <span className="set-empty-action">{action}</span>}</BaseEmptyState>;
}

