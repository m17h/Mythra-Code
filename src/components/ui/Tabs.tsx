import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "./cx";
import type { IconComponent } from "./Icon";

export interface TabItem<T extends string = string> {
  value: T;
  label: ReactNode;
  icon?: IconComponent;
  count?: number;
  disabled?: boolean;
  /** id of the tabpanel this tab controls. */
  controls?: string;
}

/**
 * Navigate between sections or pages (02 P9.6). 32px tall, 16px gaps on a 1px
 * baseline; the selected tab gets a 2px accent bar. Manual activation:
 * arrows move focus, Enter/Space activate (heavy panes don't render on every
 * arrow press). `variant="rail"` is the vertical icon rail.
 */
export function Tabs<T extends string>({ value, items, onChange, label, variant = "line", className }: {
  value: T;
  items: TabItem<T>[];
  onChange: (value: T) => void;
  label: string;
  variant?: "line" | "rail";
  className?: string;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const vertical = variant === "rail";
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const enabled = items.map((item, i) => ({ item, i })).filter(({ item }) => !item.disabled).map(({ i }) => i);
    const at = enabled.indexOf(index);
    const nextKey = vertical ? "ArrowDown" : "ArrowRight";
    const prevKey = vertical ? "ArrowUp" : "ArrowLeft";
    let next = -1;
    if (event.key === nextKey) next = enabled[(at + 1) % enabled.length];
    else if (event.key === prevKey) next = enabled[(at - 1 + enabled.length) % enabled.length];
    else if (event.key === "Home") next = enabled[0];
    else if (event.key === "End") next = enabled[enabled.length - 1];
    if (next === undefined || next < 0) return;
    event.preventDefault();
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} aria-orientation={vertical ? "vertical" : "horizontal"} className={cx("ui-tabs", `ui-tabs-${variant}`, className)}>
      {items.map((item, index) => {
        const on = item.value === value;
        const Glyph = item.icon;
        return (
          <button
            key={item.value}
            ref={(node) => { refs.current[index] = node; }}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls={item.controls}
            tabIndex={on ? 0 : -1}
            disabled={item.disabled}
            className={cx("ui-tab", on && "is-selected")}
            onClick={() => onChange(item.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {Glyph && <Glyph size={16} aria-hidden="true" />}
            <span className="ui-tab-label">{item.label}</span>
            {item.count != null && <span className="ui-badge ui-badge-count ui-num">{item.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
