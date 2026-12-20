import { useNavigate } from "@tanstack/react-router";
import { useInbox, useUsageToday } from "../data/frame.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import styles from "./pages.module.css";

/**
 * Pages centred at --page-max (layout.md). The Inbox and Usage screens are their own plan items
 * (M2.11 and the usage item); these hold their place with what the engine already reports.
 */
export function InboxPage() {
  const { entries, status } = useInbox();
  const navigate = useNavigate();
  const own = entries.filter((e) => !e.parentThreadId);
  const waiting = own.filter((e) => e.bucket === 1 || e.bucket === 2 || e.bucket === 3);
  const running = new Set(own.filter((e) => e.kind === "running").map((e) => e.threadId)).size;
  const loading = status?.phase !== "live" && status?.phase !== "stale";
  return (
    <div className={styles.scroll}>
      <div className={styles.page} data-flip="page" data-flip-x="center">
        <h1 className={styles.title}>Inbox</h1>
        <p className={styles.sub}>
          What's waiting on you, from every project: questions and approvals, failed checks, and
          work that's ready to review.
        </p>
        {loading ? (
          <div className={styles.skeleton} aria-busy="true" />
        ) : waiting.length === 0 ? (
          <div className={styles.calm}>
            <Icon name="inbox" size={32} />
            <h2 className={styles.calmTitle}>Nothing is waiting on you</h2>
            <p>
              {running === 0
                ? "No threads are working."
                : `${running === 1 ? "One thread is" : `${running} threads are`} working.`}{" "}
              When one asks you something, finishes, or fails a check, it lands here.
            </p>
            <Button icon="compose" onClick={() => void navigate({ to: "/new" })}>
              New thread
            </Button>
          </div>
        ) : (
          // The Desk's rows are M2.11; until then, the count.
          <p className={styles.lead}>
            {waiting.length === 1 ? "One thing is" : `${waiting.length} things are`} waiting on you.
          </p>
        )}
        {status?.reason && <p className={styles.error}>{status.reason}</p>}
      </div>
    </div>
  );
}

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
