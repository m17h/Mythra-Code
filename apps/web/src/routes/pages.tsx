import { useUsageToday } from "../data/frame.ts";
import styles from "./pages.module.css";

/** Pages centred at --page-max (layout.md). The Inbox is `src/inbox/` (M2.11). */
export function UsagePage() {
  const today = useUsageToday();
  return (
    <div className={styles.scroll}>
      <div className={styles.page} data-flip="page" data-flip-x="center">
        <h1 className={styles.title}>Usage</h1>
        <p className={styles.lead}>
          {today === null ? "No usage recorded today." : `$${today.toFixed(2)} estimated today.`}
        </p>
      </div>
    </div>
  );
}
