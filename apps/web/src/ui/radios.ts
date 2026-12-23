import type { KeyboardEvent } from "react";

const STEP: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/**
 * Buttons that act as one radio group: one Tab stop, and an arrow key chooses the next one. Disabled
 * is only said (`aria-disabled`): a button that turns really disabled while its choice is saved drops
 * the focus, and the next arrow key goes nowhere.
 */
export function radios<T extends string>({
  label,
  values,
  value,
  onChange,
  disabled,
}: {
  label: string;
  values: readonly T[];
  /** The one chosen; none when it isn't one of these. */
  value: unknown;
  onChange: (v: T) => void;
  disabled?: boolean | undefined;
}) {
  const stop = values.find((v) => v === value) ?? values[0];
  return {
    group: {
      role: "radiogroup",
      "aria-label": label,
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
        const step = STEP[e.key];
        if (!step || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
        const buttons = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")];
        const at = buttons.indexOf(e.target as HTMLElement);
        if (at < 0) return;
        e.preventDefault();
        const to = (at + step + values.length) % values.length;
        const next = values[to];
        if (disabled || next === undefined) return;
        onChange(next);
        buttons[to]?.focus();
      },
    },
    radio: (v: T) => ({
      role: "radio",
      "aria-checked": v === value,
      "aria-disabled": disabled || undefined,
      tabIndex: v === stop ? 0 : -1,
      onClick: () => {
        if (!disabled) onChange(v);
      },
    }),
  };
}
