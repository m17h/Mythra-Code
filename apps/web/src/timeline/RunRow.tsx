// The condensed run (screens.md › The condensed run and its work log): one line above the turn's
// reply, "› Worked for 2m 40s · read 9 files, 2 edits, 2 commands". While the engine says the turn
// runs, the live line carries its state and time, so this line only lists the work so far ("› Read
// 3 files, 1 edit") and waits for the first step. It unfolds into the work log, one 26 px row per
// step; a command's output opens inline under its row. Times come from the engine's timestamps; a
// timer only counts.
import { selectOutput } from "@mythra/client";
import { useEffect, useState } from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import { useOpen, useTimelineEnv } from "./context.ts";
import { Icon, type IconName, Spinner } from "./icons.tsx";
import { OutputLog } from "./output/OutputLog.tsx";
import { ACTIVE, formatDuration, type Turn, type WorkItem, workSummary } from "./rows.ts";
import styles from "./timeline.module.css";

/** Elapsed time since an engine timestamp, as text that changes once a second. */
export function useElapsed(since: string | undefined, until: string | undefined, coarse = false) {
  const live = !!since && !until;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  if (!since) return "";
  const start = Date.parse(since);
  const end = until ? Date.parse(until) : now;
  return Number.isNaN(start) || Number.isNaN(end) ? "" : formatDuration(end - start, coarse);
}

export function RunRow({
  rowKey,
  turn,
  work,
}: {
  rowKey: string;
  turn: Turn | undefined;
  work: readonly WorkItem[];
}) {
  const [open, toggle] = useOpen(rowKey);
  const running = !!turn && ACTIVE.has(turn.status);
  // Never a clock while running: the live line already counts (QA found "Working for 1m" twice).
  const elapsed = useElapsed(
    running ? undefined : turn?.startedAt,
    turn?.endedAt ?? turn?.startedAt,
  );
  const summary = workSummary(work);
  const empty = work.length === 0;
  if (running && empty) return null;
  const lead = running
    ? summary
      ? summary.charAt(0).toUpperCase() + summary.slice(1)
      : "Work log"
    : turn?.startedAt && turn.endedAt
      ? `Worked for ${elapsed}`
      : "Work log";
  const tail = running ? "" : summary;
  return (
    <div className={styles.run}>
      <button
        type="button"
        className={styles.worked}
        aria-expanded={empty ? undefined : open}
        disabled={empty}
        onClick={toggle}
      >
        <Icon name="chevron" size={12} className={styles.chev} />
        <span>{lead}</span>
        {tail && (
          <>
            <span className={styles.sepDot} aria-hidden="true" />
            <span>{tail}</span>
          </>
        )}
      </button>
      {open && !empty && (
        <div className={styles.wlog}>
          {work.map((w) => (
            <WorkRow key={w.id} item={w} />
          ))}
        </div>
      )}
    </div>
  );
}

const VERB: Record<string, [IconName, string]> = {
  read: ["file", "Read"],
  edit: ["pencil", "Edited"],
  command: ["terminal", "Ran"],
  search: ["search", "Searched"],
  web: ["globe", "Fetched"],
  mcp: ["plug", "Called"],
  mythra: ["plug", "Called"],
  other: ["dot", "Did"],
};

function WorkRow({ item }: { item: WorkItem }) {
  const [open, toggle] = useOpen(`out:${item.id}`);
  if (!("tool" in item)) {
    const first = item.text.trim().split("\n")[0] ?? "";
    return (
      <>
        <button type="button" className={styles.wl} aria-expanded={open} onClick={toggle}>
          <Icon name="thought" className={styles.wlIcon} />
          <span className={styles.verb}>Thought</span>
          <span className={styles.wlText}>{first}</span>
          {item.streaming && <Spinner size={12} />}
        </button>
        {open && <p className={styles.thought}>{item.text}</p>}
      </>
    );
  }
  const [icon, verb] = VERB[item.tool] ?? ["dot", "Did"];
  const what = item.command?.cmd ?? item.paths?.[0] ?? item.title;
  const extra = item.paths && item.paths.length > 1 ? ` and ${item.paths.length - 1} more` : "";
  const code = !!item.command || !!item.paths?.length;
  const expandable = !!item.outputId || (!!item.summary && item.summary.length > 40);
  const meta =
    item.status === "running" ? (
      <Spinner size={12} />
    ) : item.status === "failed" ? (
      <span className={styles.negative}>
        {item.command?.exitCode !== undefined ? `exit ${item.command.exitCode}` : "failed"}
      </span>
    ) : item.status === "cancelled" ? (
      "cancelled"
    ) : item.command?.exitCode !== undefined ? (
      `exit ${item.command.exitCode}`
    ) : item.summary && item.summary.length <= 40 ? (
      item.summary
    ) : null;
  const body = (
    <>
      <Icon name={icon} className={styles.wlIcon} />
      <span className={styles.verb}>{verb}</span>
      {code ? (
        <code className={styles.wlText} title={what}>
          {what}
        </code>
      ) : (
        <span className={styles.wlText} title={what}>
          {what}
        </span>
      )}
      {extra && <span className={styles.verb}>{extra}</span>}
      {meta !== null && <span className={styles.meta}>{meta}</span>}
    </>
  );
  return (
    <>
      {expandable ? (
        <button type="button" className={styles.wl} aria-expanded={open} onClick={toggle}>
          {body}
        </button>
      ) : (
        <div className={styles.wl}>{body}</div>
      )}
      {open && item.outputId && <CommandOutput outputId={item.outputId} />}
      {open && !item.outputId && item.summary && <p className={styles.thought}>{item.summary}</p>}
    </>
  );
}

/** Subscribes to the output topic only while its block is open. */
function CommandOutput({ outputId }: { outputId: string }) {
  const client = useClient();
  const env = useTimelineEnv();
  useEffect(() => client.subscribe("output", { outputId }).unsubscribe, [client, outputId]);
  const output = useSelector((s) => selectOutput(s, outputId));
  if (!output) return <div className={styles.outputWait}>Loading output…</div>;
  if (!output.tail)
    return (
      <div className={styles.outputWait}>
        {output.info?.ended ? "No output." : "No output yet."}
      </div>
    );
  return <OutputLog text={output.tail} open={env.openLink} truncated={output.tailOffset > 0} />;
}
