// Disk space (M4.6; screens.md › Disk space): what Mythra's own folders take, the budget for them,
// and which worktrees can go. Cleanup follows Land's rules (decisions/0010): nothing with uncommitted
// changes, nothing in use, no commit that's only there, and only what Mythra made. The engine decides
// that and says why something stays; the user picks what goes.
import { bytesText, DISK_CLEAN_MAX, diskTotal } from "@mythra/protocol";
import { useState } from "react";
import { useCommand } from "../data/commands.ts";
import { useMinute } from "../frame/clock.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Spinner } from "../ui/Icon.tsx";
import { Meter } from "../usage/Meter.tsx";
import { ageText, NEAR_PERCENT } from "../usage/shown.ts";
import { DiskBudget } from "./DiskBudget.tsx";
import { DiskFolders } from "./DiskFolders.tsx";
import { useDiskBudget, useDiskUsage, useFolders } from "./data.ts";
import styles from "./disk.module.css";
import { closeDiskSpace, useDiskSpaceOpen } from "./open.ts";
import {
  type Cleaned,
  cleanedText,
  type DiskUsage,
  folderGroups,
  freesText,
  usedText,
  worktreesText,
} from "./words.ts";

/** Mounted once, in the frame: the Inbox's line, Ctrl+K and a warning before a start all open it. */
export function DiskHost() {
  const open = useDiskSpaceOpen();
  return (
    <Dialog
      open={open}
      onClose={closeDiskSpace}
      wide
      title="Disk space"
      description="What Mythra's own folders take: the worktrees agents work in, and the snapshots behind Undo and Receipts. Your project folders aren't counted."
    >
      <Body />
    </Dialog>
  );
}

function Body() {
  const usage = useDiskUsage();
  const list = useFolders(usage?.measuredAt);
  const clean = useCommand("disk.clean");
  /** What the user picked or unpicked; the rest follows its group. */
  const [picks, setPicks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [done, setDone] = useState<Cleaned>();

  const groups = list.folders && folderGroups(list.folders);
  const picked = groups
    ? [
        ...groups.done.filter((f) => picks.get(f.checkoutId) ?? true),
        ...groups.open.filter((f) => picks.get(f.checkoutId) ?? false),
      ].slice(0, DISK_CLEAN_MAX)
    : [];
  const frees = freesText(picked);
  const pick = (ids: readonly string[], on: boolean) =>
    setPicks((was) => new Map([...was, ...ids.map((id) => [id, on] as const)]));

  const run = async () => {
    const worktrees = picked.map((f) => ({ checkoutId: f.checkoutId, rev: f.rev }));
    const r = await clean.run({ worktrees });
    list.again();
    if (r) setDone(r.result);
  };

  return (
    <div className={styles.body}>
      <Sizes usage={usage} />
      <DiskBudget />
      <DiskFolders
        groups={groups}
        error={list.error}
        again={list.again}
        picked={new Set(picked.map((f) => f.checkoutId))}
        pick={pick}
        busy={clean.pending}
      />
      {done && <Result done={done} />}
      {clean.error && (
        <p className={styles.error} role="alert">
          Nothing more was removed. {clean.error}
        </p>
      )}
      <div className={styles.actions}>
        {picked.length > 0 && frees && <span className={styles.frees}>Frees {frees}</span>}
        <Button data-autofocus="" onClick={closeDiskSpace}>
          Close
        </Button>
        <Button
          variant="key"
          busy={clean.pending}
          disabled={picked.length === 0 || clean.disabled}
          onClick={() => void run()}
        >
          {picked.length === 0 ? "Remove worktrees" : `Remove ${worktreesText(picked.length)}`}
        </Button>
      </div>
    </div>
  );
}

function Sizes({ usage }: { usage: DiskUsage | null }) {
  const budget = useDiskBudget();
  const measure = useCommand("disk.measure");
  const now = useMinute();
  if (!usage) {
    return (
      <p className={styles.loading} role="status">
        <Spinner /> Reading what they take…
      </p>
    );
  }
  const percent = budget ? (diskTotal(usage) / budget) * 100 : null;
  const of = percent !== null && percent >= 100 ? "over" : "of";
  const age = ageText([usage.measuredAt ?? undefined], now);
  const line = (what: string, bytes: number) => (
    <div>
      <dt>{what}</dt>
      <dd>{bytesText(bytes)}</dd>
    </div>
  );
  return (
    <section className={styles.sizes} aria-label="What they take">
      <div className={styles.total}>
        <b>{usedText(usage)}</b>
        {budget !== undefined && (
          <span>
            {of} your {bytesText(budget)} budget
          </span>
        )}
        {percent !== null && (
          <span className={styles.totalMeter}>
            <Meter percent={percent} near={percent >= NEAR_PERCENT} width={160} />
          </span>
        )}
      </div>
      <dl className={styles.parts}>
        {line(worktreesText(usage.worktrees.count), usage.worktrees.bytes)}
        {line("Snapshots", usage.snapshots.bytes)}
        {usage.copies.bytes > 0 &&
          line("Copies for checks and second opinions", usage.copies.bytes)}
        {usage.freeBytes !== null && line("Free on this drive", usage.freeBytes)}
      </dl>
      <div className={styles.when}>
        {usage.measuring ? (
          <span role="status">
            <Spinner size={12} /> Measuring
            {usage.unmeasured > 0 && `, ${worktreesText(usage.unmeasured)} to go`}…
          </span>
        ) : (
          <>
            <span>Measured {age?.replace("as of ", "") ?? "just now"}</span>
            <Button
              size="sm"
              variant="ghost"
              disabled={measure.disabled}
              onClick={() => void measure.run({})}
            >
              Measure again
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

function Result({ done }: { done: Cleaned }) {
  const { text, stayed } = cleanedText(done);
  return (
    <div className={styles.result} role="status">
      <strong>{text}</strong>
      {stayed.length > 0 && (
        <ul>
          {stayed.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
