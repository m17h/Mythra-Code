// The effort of the current model, under the picker's panes (decisions/0017, F14). A click applies a
// level and leaves the picker open. A right-click, the menu key or Shift+F10 on a level makes it the
// default for new threads, which is tagged over its level.
import { useState } from "react";
import { effortLabel } from "../composer/binding.ts";
import { PickerSegmented } from "../ui/Picker/index.ts";
import { useDefaultEffort } from "./defaults.ts";
import styles from "./ModelPicker.module.css";

/** On from the end of the line, round a right angle and up at the levels. Whole-pixel lines, 2 px wide. */
function HintArrow() {
  return (
    <svg
      className={styles.hintArrow}
      width="24"
      height="18"
      viewBox="0 0 24 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M1 17h12a5 5 0 0 0 5-5V2M13 7l5-5 5 5" />
    </svg>
  );
}

export function EffortRow({
  efforts,
  value,
  onChange,
}: {
  efforts: readonly string[];
  value: string | undefined;
  onChange: (effort: string) => void;
}) {
  const standard = useDefaultEffort();
  const [said, setSaid] = useState("");
  const name = effortLabel(standard.value);
  function makeDefault(effort: string) {
    if (!standard.canSave) return setSaid("The default effort can't be changed right now.");
    if (effort !== standard.value) standard.save(effort);
    setSaid(`${effortLabel(effort)} is the default effort for new threads.`);
  }
  return (
    <>
      {!efforts.includes(standard.value) && (
        <div className={styles.effortHead}>
          <span
            className={styles.badge}
            data-tip={`New threads start on ${name}, or the nearest level their model has.`}
          >
            Default: {name}
          </span>
        </div>
      )}
      <PickerSegmented
        label="Effort"
        description={`New threads start on ${name}`}
        options={efforts.map((e) => ({
          value: e,
          label: effortLabel(e),
          ...(e === standard.value
            ? { badge: "Default", tip: "New threads start with this effort" }
            : {
                tip: "Right-click to make default",
                description: "Shift+F10 makes it the default for new threads",
              }),
        }))}
        value={value}
        onChange={onChange}
        onMenu={makeDefault}
      />
      {standard.canSave && (
        <p className={styles.hint}>
          Right-click a level to make it the default everywhere
          <HintArrow />
        </p>
      )}
      <p className={styles.srOnly} role="status">
        {said}
      </p>
      {standard.error && (
        <p className={styles.note} role="alert">
          Your default effort wasn't saved: {standard.error}
        </p>
      )}
    </>
  );
}
