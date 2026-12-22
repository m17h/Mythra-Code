// The Inbox's disk line (M4.6; screens.md › Inbox): what Mythra's worktrees and snapshots take, how
// much of the budget that is, and the way to Disk space.
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Meter } from "../usage/Meter.tsx";
import { useDiskBudget, useDiskUsage } from "./data.ts";
import styles from "./disk.module.css";
import { openDiskSpace } from "./open.ts";
import { diskLine } from "./words.ts";

export function DiskLine() {
  const usage = useDiskUsage();
  const line = diskLine(usage, useDiskBudget());
  if (!line) return null;
  return (
    <div className={styles.line} data-flip="disk-line">
      <Icon name="disk" size={16} />
      <span className={styles.lineText}>{line.text}</span>
      {line.percent !== null && <Meter percent={line.percent} near={line.near} width={96} />}
      <Button size="sm" variant={line.over ? "default" : "ghost"} onClick={openDiskSpace}>
        {line.over ? "Free up space…" : "Disk space…"}
      </Button>
    </div>
  );
}
