// The effort of the current model, under the picker's panes (decisions/0017, F14). A click applies a
// level and leaves the picker open. A right-click, the menu key or Shift+F10 on a level makes it the
// default for new threads, which is tagged over its level.
import { useState } from "react";
import { effortLabel } from "../composer/binding.ts";
import { PickerSegmented } from "../ui/Picker/index.ts";
import { useDefaultEffort } from "./defaults.ts";
import styles from "./ModelPicker.module.css";

export function EffortRow({
  efforts,
  value,
  onChange,
  model,
}: {
  efforts: readonly string[];
  value: string | undefined;
  onChange: (effort: string) => void;
  /** Whose levels these are. */
  model: string;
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
        scope={model}
      />
      {standard.canSave && (
        <p className={styles.note}>Right-click a level to make it the default everywhere</p>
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
