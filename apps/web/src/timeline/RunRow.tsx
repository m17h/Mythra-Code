// The condensed run (screens.md › The condensed run and its work log): one line above the turn's
// reply, "› Worked for 2m 40s · read 9 files, 2 edits, 2 commands". While the engine says the turn
// runs, the live line carries its state and time, so this line only lists the work so far ("› Read
// 3 files, 1 edit") and waits for the first step. It unfolds into the work log, one 26 px row per
// step; a command's output opens inline under its row. Times come from the engine's timestamps; a
// timer only counts.
import { selectOutput } from "@mythra/client";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import dw from "../done-when/doneWhen.module.css";
import { DoneWhenUnder } from "../done-when/Lines.tsx";
import { PinAction } from "../done-when/PinAction.tsx";
import { unlessSelecting } from "../ui/selecting.ts";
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
  const { threadId } = useTimelineEnv();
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
        onClick={unlessSelecting(toggle)}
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
        <div className={styles.wlog} data-share="fold">
          {work.map((w) => (
            <WorkRow key={w.id} item={w} />
          ))}
        </div>
      )}
      <DoneWhenUnder threadId={threadId} itemIds={work.map((w) => w.id).join(" ")} />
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
        <button
          type="button"
          className={styles.wl}
          aria-expanded={open}
          onClick={unlessSelecting(toggle)}
        >
          <Icon name="thought" className={styles.wlIcon} />
          <span className={styles.verb}>Thought</span>
          <span className={styles.wlText}>{first}</span>
          {item.streaming && <Spinner size={12} />}
        </button>
        {open && (
          <p className={styles.thought} data-share="fold">
            {item.text}
          </p>
        )}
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
  const line = expandable ? (
    <button
      type="button"
      className={styles.wl}
      aria-expanded={open}
      onClick={unlessSelecting(toggle)}
    >
      {body}
    </button>
  ) : (
    <div className={styles.wl}>{body}</div>
  );
  return (
    <>
      {item.command && !item.command.cmd.includes("\n") ? (
        <Pinnable item={item.id} cmd={item.command.cmd} line={line} />
      ) : (
        line
      )}
      {open && item.outputId && (
        <div data-share="fold">
          <CommandOutput outputId={item.outputId} />
        </div>
      )}
      {open && expandable && !item.outputId && (
        <p className={styles.thought} data-share="fold">
          {item.summary}
        </p>
      )}
    </>
  );
}

/** A command that ran can be what done means: its row has the pin. (A script of several lines can't:
 * a check runs one line.) */
function Pinnable({ item, cmd, line }: { item: string; cmd: string; line: ReactNode }) {
  const { threadId } = useTimelineEnv();
  const box = useRef<HTMLDivElement>(null);
  const pin = { threadId, itemId: item, text: () => cmd, from: box, command: true };
  return (
    <div ref={box} className={dw.source}>
      {line}
      <PinAction {...pin} className={dw.gutter} />
    </div>
  );
}

function CommandOutput({ outputId }: { outputId: string }) {
  const env = useTimelineEnv();
  if (!env.stills) return <LiveOutput outputId={outputId} />;
  const output = env.stills.outputs.get(outputId);
  if (!output?.tail)
    return (
      <div className={styles.outputWait}>{output ? "No output." : "Its output wasn't saved."}</div>
    );
  return <OutputLog text={output.tail} open={env.openLink} truncated={output.truncated} />;
}

/** Subscribes to the output topic only while its block is open. */
function LiveOutput({ outputId }: { outputId: string }) {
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
