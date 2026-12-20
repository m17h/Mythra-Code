import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import { Button, Kbd } from "../ui/Button.tsx";
import styles from "./Drawer.module.css";
import { errorText, openLink, type RunSession } from "./data.ts";
import { type FoundLink, findLinks, type Link, type LinkContext } from "./links.ts";
import { type LogLine, logFor } from "./log.ts";
import { openRunCommands, useRunShared } from "./runState.ts";

/**
 * The Run tab (screens.md › The Run and Terminal drawer): the Run command's output as a virtualized
 * mono log with ANSI colours and clickable links, following the end while you're at the end. Idle,
 * it says nothing is running and how to start it; a gesture that failed shows why, with the fix.
 */
export function RunPanel({
  threadId,
  run,
  command,
  cwd,
  onLinkError,
}: {
  threadId: string;
  run: RunSession | undefined;
  command: string | null;
  cwd: string;
  onLinkError: (message: string) => void;
}) {
  const shared = useRunShared();
  const error = shared.errors.get(threadId);
  return (
    <>
      {error && (
        <div className={styles.errorCard} role="alert">
          <p className={styles.errorTitle}>Run didn't start</p>
          <p className={styles.errorDetail}>{error.message}</p>
          <div className={styles.errorActions}>
            <Button size="sm" onClick={() => openRunCommands(threadId)}>
              Edit commands…
            </Button>
          </div>
        </div>
      )}
      {run ? (
        <RunLog run={run} cwd={cwd} onLinkError={onLinkError} />
      ) : (
        !error && (
          <div className={styles.idle}>
            <p>Nothing is running in this checkout.</p>
            {command ? (
              <p className={styles.quiet}>
                Start <code>{command}</code> with Run in the toolbar, or press <Kbd keys="F5" />.
              </p>
            ) : (
              <p className={styles.quiet}>
                <Button size="sm" variant="ghost" onClick={() => openRunCommands(threadId)}>
                  Set the Run command…
                </Button>
              </p>
            )}
          </div>
        )
      )}
    </>
  );
}

const LINE_H = 20;

function RunLog({
  run,
  cwd,
  onLinkError,
}: {
  run: RunSession;
  cwd: string;
  onLinkError: (message: string) => void;
}) {
  const client = useClient();
  useEffect(
    () => client.subscribe("output", { outputId: run.outputId }).unsubscribe,
    [client, run.outputId],
  );
  const buf = useSelector((s) => s.outputs.get(run.outputId));
  const log = logFor(run.outputId);
  // Feed the log during render: it only ever moves forward, and the same buffer is a no-op.
  if (buf) log.sync(buf);
  const lines = log.lines;
  const footer = endLine(run);
  const count = lines.length + (log.cut ? 1 : 0) + (footer ? 1 : 0);

  const keyAt = (i: number) => {
    if (log.cut && i === 0) return "cut";
    const line = lines[i - (log.cut ? 1 : 0)];
    return line ? line.id : "end";
  };
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const v = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    estimateSize: () => LINE_H,
    overscan: 24,
    getItemKey: keyAt,
  });

  // Follow the end while you're at the end; scrolling up stops following until you come back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the log grows
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current && count > 0) v.scrollToIndex(count - 1, { align: "end" });
  }, [count, log.version]);

  const ctx = useMemo<LinkContext>(() => ({ cwd }), [cwd]);
  const open = (link: Link) =>
    void openLink(link).catch((err: unknown) => onLinkError(errorText(err)));

  return (
    <div
      ref={scroller}
      className={styles.scroll}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
      }}
    >
      <div className={styles.log} style={{ height: v.getTotalSize() }}>
        {v.getVirtualItems().map((row) => {
          let content: ReactNode;
          let cls = styles.ln;
          if (log.cut && row.index === 0) {
            content = "Earlier output isn't shown here.";
            cls = `${styles.ln} ${styles.dim}`;
          } else {
            const line = lines[row.index - (log.cut ? 1 : 0)];
            if (line) content = <Line line={line} ctx={ctx} open={open} />;
            else {
              content = footer;
              cls = `${styles.ln} ${run.status === "exited" && run.exitCode === 0 ? styles.dim : styles.failLine}`;
            }
          }
          return (
            <div
              key={row.key}
              ref={v.measureElement}
              data-index={row.index}
              className={cls}
              style={{ transform: `translateY(${row.start}px)` }}
            >
              {content || " "}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** What the log says after the process ends. */
function endLine(run: RunSession): string | null {
  const what = run.command;
  if (run.status === "exited") {
    return run.exitCode === undefined
      ? `${what} exited`
      : `${what} exited with code ${run.exitCode}`;
  }
  if (run.status === "failed") {
    return run.failedPhase === "setup"
      ? `Before each run (${run.beforeEachRun ?? "setup"}) failed${run.exitCode === undefined ? "" : ` with code ${run.exitCode}`}, so ${what} didn't start`
      : `${what} didn't start`;
  }
  if (run.status === "lost") return `${what} was lost when the engine stopped`;
  return null;
}

const linkCache = new WeakMap<LogLine, FoundLink[]>();

function Line({
  line,
  ctx,
  open,
}: {
  line: LogLine;
  ctx: LinkContext;
  open: (link: Link) => void;
}) {
  let links = linkCache.get(line);
  if (!links) {
    links = line.text.length > 4096 ? [] : findLinks(line.text, ctx);
    linkCache.set(line, links);
  }
  // Cut the styled runs at link edges, so a link can cross colours and a colour can cross links.
  const parts: ReactNode[] = [];
  let at = 0;
  let li = 0;
  let pending: ReactNode[] = [];
  for (const [ri, r] of line.runs.entries()) {
    let i = 0;
    while (i < r.text.length) {
      const link = links[li];
      const pos = at + i;
      let to = r.text.length;
      if (link && pos < link.start) to = Math.min(to, link.start - at);
      else if (link && pos < link.end) to = Math.min(to, link.end - at);
      const text = r.text.slice(i, to);
      const piece = r.style ? (
        <span key={`${ri}:${i}`} className={classes(r.style)}>
          {text}
        </span>
      ) : (
        text
      );
      if (link && pos >= link.start && pos < link.end) pending.push(piece);
      else parts.push(piece);
      i = to;
      if (link && at + i >= link.end) {
        parts.push(
          <LinkText key={`l${link.start}`} link={link} open={open}>
            {pending}
          </LinkText>,
        );
        pending = [];
        li++;
      }
    }
    at += r.text.length;
  }
  return <>{parts}</>;
}

function LinkText({
  link,
  open,
  children,
}: {
  link: Link;
  open: (link: Link) => void;
  children: ReactNode;
}) {
  const go = (e: MouseEvent) => {
    e.preventDefault();
    open(link);
  };
  return (
    <a
      className={styles.link}
      href={link.kind === "url" ? link.target : fileHref(link.target)}
      data-tip={link.kind === "url" ? "Open in your browser" : "Open in your editor"}
      onClick={go}
    >
      {children}
    </a>
  );
}

function fileHref(path: string): string {
  const p = path.replace(/\\/g, "/");
  return `file://${p.startsWith("/") ? "" : "/"}${encodeURI(p)}`;
}

function classes(style: string): string {
  return style
    .split(" ")
    .map((k) => styles[`s-${k}`] ?? "")
    .join(" ");
}
