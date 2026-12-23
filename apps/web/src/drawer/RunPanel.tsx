import type { RunCommand } from "@mythra/protocol";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { Button, Kbd } from "../ui/Button.tsx";
import { fixMessage, tellingLine, useAskAgent } from "./askAgent.ts";
import styles from "./Drawer.module.css";
import { errorText, openLink, type RunSession } from "./data.ts";
import { type FoundLink, findLinks, type Link, type LinkContext } from "./links.ts";
import { type LogLine, logFor } from "./log.ts";
import { openRunCommands, runName, runView, useRunActions, useRunShared } from "./runState.ts";

/**
 * The Run tab (screens.md › The Run and Terminal drawer): the Run command's output as a virtualized
 * mono log with ANSI colours and clickable links, following the end while you're at the end. Idle,
 * it says nothing is running and how to start it; a gesture that failed shows why, with the fix, and
 * so does a command that failed, with the agent one press away.
 */
export function RunPanel({
  threadId,
  run,
  projectId,
  commands,
  cwd,
  onLinkError,
}: {
  threadId: string;
  run: RunSession | undefined;
  projectId: string | undefined;
  commands: readonly RunCommand[];
  cwd: string;
  onLinkError: (message: string) => void;
}) {
  const error = useRunShared().errors.get(threadId);
  const first = commands[0];
  return (
    <>
      {error &&
        (error.code === "PROJECT_UNTRUSTED" && projectId ? (
          <TrustCard threadId={threadId} projectId={projectId} commandId={error.commandId} />
        ) : (
          <div className={styles.errorCard} role="alert">
            <p className={styles.errorTitle}>Run didn't start</p>
            <p className={styles.errorDetail}>{error.message}</p>
            <div className={styles.errorActions}>
              <Button size="sm" onClick={() => openRunCommands(threadId)}>
                Edit commands…
              </Button>
            </div>
          </div>
        ))}
      {run ? (
        <RunLog
          threadId={threadId}
          run={run}
          known={commands.some((c) => c.id === run.commandId)}
          failure={!error && runView(run).failed}
          cwd={cwd}
          onLinkError={onLinkError}
        />
      ) : (
        !error && (
          <div className={styles.idle}>
            <p>Nothing is running in this checkout.</p>
            {first ? (
              <p className={styles.quiet}>
                Start {first.name} with Run in the toolbar, or press <Kbd keys="F5" />.
              </p>
            ) : (
              <p className={styles.quiet}>
                <Button size="sm" variant="ghost" onClick={() => openRunCommands(threadId)}>
                  Set up Run…
                </Button>
              </p>
            )}
          </div>
        )
      )}
    </>
  );
}

/** The first Run in a project whose commands nobody has said may run here yet. */
function TrustCard({
  threadId,
  projectId,
  commandId,
}: {
  threadId: string;
  projectId: string;
  commandId: RunCommand["id"] | undefined;
}) {
  const { trustAndStart } = useRunActions(threadId);
  const allowed = useCanCall("project.trust");
  return (
    <div className={styles.errorCard} role="alert">
      <p className={styles.errorTitle}>Trust this project to run its commands?</p>
      <p className={styles.cardText}>
        Run, checks and worktree setup run commands from this folder on your PC. Trust it only if
        you know where its code comes from.
      </p>
      <div className={styles.errorActions}>
        <Button
          size="sm"
          variant="key"
          disabled={!allowed}
          onClick={() => void trustAndStart(projectId, commandId)}
        >
          Trust and run
        </Button>
      </div>
    </div>
  );
}

/** A command that failed: how, the line that says why, and the ways on. */
function FailedCard({
  threadId,
  run,
  known,
  lines,
}: {
  threadId: string;
  run: RunSession;
  /** The command it ran is still one of the project's. */
  known: boolean;
  lines: readonly LogLine[];
}) {
  const { start, canStart } = useRunActions(threadId);
  const agent = useAskAgent(threadId);
  const [asked, setAsked] = useState(false);
  const lost = run.status === "lost";
  const why = lost ? null : tellingLine(lines);
  return (
    <div className={styles.errorCard} role="status">
      <p className={styles.errorTitle}>{endLine(run)}</p>
      {why && <p className={styles.errorDetail}>{why}</p>}
      <div className={styles.errorActions}>
        {!lost && (
          <Button
            size="sm"
            variant="key"
            disabled={!agent.allowed || asked}
            tip="Sends the error in this thread"
            onClick={async () => setAsked(await agent.ask(fixMessage(run, lines)))}
          >
            {asked ? "Sent to the agent" : "Ask the agent to fix it"}
          </Button>
        )}
        <Button
          size="sm"
          disabled={!canStart}
          onClick={() => void start(known ? run.commandId : undefined)}
        >
          Run again
        </Button>
        {!lost && (
          <Button size="sm" variant="ghost" onClick={() => openRunCommands(threadId)}>
            Edit commands…
          </Button>
        )}
      </div>
      {agent.error && <p className={styles.errorDetail}>{agent.error}</p>}
    </div>
  );
}

const LINE_H = 20;

function RunLog({
  threadId,
  run,
  known,
  failure,
  cwd,
  onLinkError,
}: {
  threadId: string;
  run: RunSession;
  known: boolean;
  /** It failed: the card says how it ended, so the log's last line needn't. */
  failure: boolean;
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
  const footer = failure ? null : endLine(run);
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
    <>
      {failure && (
        <FailedCard key={run.id} threadId={threadId} run={run} known={known} lines={lines} />
      )}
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
                cls = `${styles.ln} ${styles.dim}`;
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
    </>
  );
}

/** What the log says after the process ends. */
function endLine(run: RunSession): string | null {
  const what = runName(run);
  const code = run.exitCode === undefined ? "" : ` with code ${run.exitCode}`;
  if (run.stopped) return run.endedAt ? `${what} was stopped` : null;
  if (run.status === "exited") return `${what} ${run.exitCode ? "failed" : "ended"}${code}`;
  if (run.status === "failed") {
    return run.failedPhase === "setup"
      ? `The command before it (${run.beforeEachRun ?? "setup"}) failed${code}, so ${what} didn't start`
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
