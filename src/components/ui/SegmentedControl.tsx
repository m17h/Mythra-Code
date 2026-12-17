import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "./cx";
import type { IconComponent } from "./Icon";

export interface SegmentOption<T extends string = string> {
  value: T;
  label: ReactNode;
  icon?: IconComponent;
  count?: number;
  disabled?: boolean;
  /** Accessible name when the label is an icon only. */
  ariaLabel?: string;
}

/**
 * Switch the view of the same thing (02 P9.5). A recessed track with a raised
 * thumb on the selected segment. role="radiogroup": arrows move and select,
 * Home/End jump to the ends. Never stack Tabs and a segmented control in one
 * header. `fill` gives equal-width segments.
 */
export function SegmentedControl<T extends string>({ value, options, onChange, label, size = "md", fill = false, className }: {
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
  label: string;
  size?: "sm" | "md";
  fill?: boolean;
  className?: string;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const enabled = options.map((option, index) => ({ option, index })).filter(({ option }) => !option.disabled);
  const move = (event: KeyboardEvent, from: number) => {
    const at = enabled.findIndex(({ index }) => index === from);
    let next = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (at + 1) % enabled.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (at - 1 + enabled.length) % enabled.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = enabled.length - 1;
    if (next < 0) return;
    event.preventDefault();
    const target = enabled[next];
    onChange(target.option.value);
    refs.current[target.index]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className={cx("ui-segmented", `ui-segmented-${size}`, fill && "is-fill", className)}>
      {options.map((option, index) => {
        const on = option.value === value;
        const Glyph = option.icon;
        return (
          <button
            key={option.value}
            ref={(node) => { refs.current[index] = node; }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={option.ariaLabel}
            tabIndex={on ? 0 : -1}
            disabled={option.disabled}
            className={cx("ui-segment", on && "is-selected")}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => move(event, index)}
          >
            {Glyph && <Glyph size={14} aria-hidden="true" />}
            {option.label != null && option.label !== "" && <span className="ui-segment-label">{option.label}</span>}
            {option.count != null && <span className="ui-badge ui-badge-count ui-num">{option.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
