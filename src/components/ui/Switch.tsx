import { Check, Minus } from "lucide-react";
import type { InputHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

/**
 * The one on/off switch (02 P9.7): accent track when on with a white knob in
 * every theme, a recessed neutral track when off, a knob that slides; never a
 * native checkbox. md is 32×18 (14px knob), sm 26×14 (10px knob).
 *
 * Two shapes share one look (the `.toggle-switch` class themes target, styled
 * in src/styles/ui/toggle.css; Settings' `Switch` in SettingsBits.tsx uses it
 * too):
 *
 * - `<Switch>` is the control itself, for rows that keep their own label
 *   outside it. Give it `label` (or `labelledBy`) so it has a name.
 * - `<SwitchTrack>` is only the picture. Use it when a whole row is the
 *   control (`<button role="switch" aria-checked>` wrapping an icon, a title,
 *   a description and the track), which gives a much larger hit target.
 *
 * `size="sm"` is for menus and dense lists; `md` is the default for
 * Settings-style rows. A whole row may be the switch (`[role=switch]` wrapping
 * a `SwitchTrack`), which gives a much larger hit target.
 */
export type SwitchSize = "sm" | "md";

export function SwitchTrack({ on, size = "md", className = "" }: { on: boolean; size?: SwitchSize; className?: string }) {
  return <span className={`toggle-switch lm-switch lm-switch-${size}${on ? " on" : ""}${className ? ` ${className}` : ""}`} aria-hidden="true"><span /></span>;
}

export function Switch({
  checked,
  onChange,
  label,
  labelledBy,
  describedBy,
  disabled,
  unavailable,
  onUnavailable,
  size = "md",
  className = "",
  title,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Accessible name when there is no visible label to point at. */
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  disabled?: boolean;
  /** Focusable but inert: announces `aria-disabled` and calls `onUnavailable` instead. */
  unavailable?: boolean;
  onUnavailable?: () => void;
  size?: SwitchSize;
  className?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-disabled={unavailable || undefined}
      disabled={disabled}
      title={title}
      className={`toggle-switch lm-switch lm-switch-${size}${checked ? " on" : ""}${unavailable ? " unavailable" : ""}${className ? ` ${className}` : ""}`}
      onClick={() => {
        if (unavailable) { onUnavailable?.(); return; }
        onChange(!checked);
      }}
    >
      <span aria-hidden="true" />
    </button>
  );
}

type BoxProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "onChange" | "checked"> & {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Visible label; omit and pass aria-label for a bare box. */
  label?: ReactNode;
  description?: ReactNode;
};

/**
 * Checkbox (02 P9.7): 16×16, 4px radius, a 3:1 edge; accent fill with a check
 * when on, a bar when `indeterminate`. A real <input> underneath, so forms,
 * labels and keyboard work natively.
 */
export function Checkbox({ checked, onChange, label, description, indeterminate = false, className, disabled, ...rest }: BoxProps & { indeterminate?: boolean }) {
  return (
    <label className={cx("ui-check-row", disabled && "is-disabled", className)}>
      <span className="ui-checkbox-wrap">
        <input
          {...rest}
          type="checkbox"
          className="ui-checkbox"
          checked={checked}
          disabled={disabled}
          aria-checked={indeterminate ? "mixed" : checked}
          ref={(node) => { if (node) node.indeterminate = indeterminate; }}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="ui-checkbox-box" aria-hidden="true">{indeterminate ? <Minus size={12} strokeWidth={2.5} /> : checked ? <Check size={12} strokeWidth={2.5} /> : null}</span>
      </span>
      {(label || description) && <span className="ui-check-copy">
        {label && <span className="ui-check-label">{label}</span>}
        {description && <span className="ui-check-description">{description}</span>}
      </span>}
    </label>
  );
}

/** Radio (02 P9.7): a 16px circle; accent fill with a 6px dot when chosen. Group them with role="radiogroup". */
export function Radio({ checked, onChange, label, description, className, disabled, ...rest }: BoxProps) {
  return (
    <label className={cx("ui-check-row", disabled && "is-disabled", className)}>
      <span className="ui-checkbox-wrap">
        <input {...rest} type="radio" className="ui-radio" checked={checked} disabled={disabled} onChange={(event) => { if (event.target.checked) onChange(true); }} />
        <span className="ui-radio-dot" aria-hidden="true" />
      </span>
      {(label || description) && <span className="ui-check-copy">
        {label && <span className="ui-check-label">{label}</span>}
        {description && <span className="ui-check-description">{description}</span>}
      </span>}
    </label>
  );
}
