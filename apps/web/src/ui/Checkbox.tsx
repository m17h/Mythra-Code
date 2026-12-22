import type { InputHTMLAttributes, ReactNode, Ref } from "react";
import styles from "./Checkbox.module.css";
import { Icon } from "./Icon.tsx";

export type Checked = boolean | "mixed";

/**
 * The checkbox's box (primitives.md › Checkbox): 16 px, a `--line-3` ring; checked, `--key` with
 * an `--on-key` tick; mixed, a dash. Decorative: the row or input around it carries the state.
 */
export function CheckBox({ checked }: { checked: Checked }) {
  return (
    <span className={styles.box} data-checked={String(checked)} aria-hidden="true">
      {checked === true && <Icon name="check" size={12} />}
      {checked === "mixed" && <span className={styles.dash} />}
    </span>
  );
}

/** A labelled checkbox: a native input (keyboard, forms, screen readers) drawn as the box. */
export function Checkbox({
  checked,
  label,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "checked" | "type"> & {
  checked: boolean;
  label: ReactNode;
  ref?: Ref<HTMLInputElement>;
}) {
  return (
    <label className={styles.field}>
      <input {...rest} type="checkbox" className={styles.input} checked={checked} />
      <CheckBox checked={checked} />
      <span>{label}</span>
    </label>
  );
}
