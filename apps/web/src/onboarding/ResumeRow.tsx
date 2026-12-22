// "Finish setting up" at the sidebar's foot, while the first run was left before its end. It opens
// where the user stopped; its × says they're done with it, for good.
import { IconButton } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useOnboarding } from "./progress.ts";
import styles from "./ResumeRow.module.css";

export function ResumeRow() {
  const { at, resume, finish } = useOnboarding();
  if (at?.state !== "later") return null;
  return (
    <div className={styles.row}>
      <button type="button" className={styles.open} onClick={resume}>
        <Icon name="flag" size={16} />
        <span>Finish setting up</span>
      </button>
      <IconButton
        icon="x"
        size="sm"
        label="Don't show this again"
        className={styles.dismiss}
        onClick={finish}
      />
    </div>
  );
}
