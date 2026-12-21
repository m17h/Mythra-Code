// A search field at the top of a long menu (a provider with hundreds of models). It's one of the
// menu's stops, so ↑/↓ reach it and leave it; typing a letter anywhere in the menu starts a search
// here (Picker's key handling). The text is a filter the caller applies, never a value it saves.
import styles from "./Picker.module.css";

export function PickerSearch({
  label,
  value,
  onChange,
}: {
  /** Its accessible name and placeholder, e.g. "Search 243 models". */
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className={styles.search}>
      <input
        type="search"
        data-pick-stop=""
        data-pick-search=""
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
      />
    </div>
  );
}
