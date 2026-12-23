// One radio choice in Land's dialog: what it does under its title, or why it can't run.
import styles from "./Land.module.css";

export function Choice({
  name,
  checked,
  available,
  title,
  hint,
  onPick,
}: {
  /** The group it belongs to. */
  name: string;
  checked: boolean;
  available: boolean;
  title: string;
  hint: string;
  onPick: () => void;
}) {
  return (
    <label className={styles.choice} data-disabled={!available || undefined}>
      <input
        type="radio"
        name={name}
        checked={checked && available}
        disabled={!available}
        onChange={onPick}
      />
      <span>
        <span className={styles.choiceTitle}>{title}</span>
        <span className={styles.choiceHint}>
          {!available && <span className={styles.srOnly}>Unavailable: </span>}
          {hint}
        </span>
      </span>
    </label>
  );
}
