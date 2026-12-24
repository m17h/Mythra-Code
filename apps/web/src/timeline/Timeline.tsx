// The conversation (M2.8): a virtualized timeline (TanStack Virtual), so a 10,000-item thread costs
// what a short one does. It opens at the end, and what the agent writes never moves the view (stick.ts):
// "Jump to latest" shows when there's more below. Items above that change height keep the reading
// position, and older pages load as the top nears. The scrolling is useTranscriptScroll.ts's.
import type { TextLink, ThreadId } from "@mythra/protocol";
import { useMemo, useRef, useState } from "react";
import { AgentsAtWork } from "../agents/AgentsAtWork.tsx";
import type { From } from "../agents/back.ts";
import { useCommand } from "../data/commands.ts";
import { useScrollToShown } from "../done-when/reveal.ts";
import { FeedbackButton } from "../feedback/FeedbackButton.tsx";
import { useScrollToPassage } from "../feedback/reveal.ts";
import { Disclosure, TimelineContext, type TimelineEnv, Viewer as ViewerState } from "./context.ts";
import { Icon } from "./icons.tsx";
import { LiveLine, liveLine } from "./LiveLine.tsx";
import { useOpenUrl } from "./markdown/WebLink.tsx";
import { RowView } from "./RowView.tsx";
import styles from "./timeline.module.css";
import { ROW_KEY } from "./useKeepSelected.ts";
import { useTimeline } from "./useTimeline.ts";
import { PAD_TOP, useTranscriptScroll } from "./useTranscriptScroll.ts";
import { usePageLinks } from "./visuals/PageLinks.tsx";
import { Viewer } from "./visuals/Viewer.tsx";

export function Timeline({
  threadId,
  openThread,
  showAgents,
}: {
  threadId: ThreadId;
  /** Opens another thread (a sub-agent's) in the main window. */
  openThread?: (threadId: string, from?: From) => void;
  /** Opens the list of all the thread's agents. */
  showAgents?: (() => void) | undefined;
}) {
  const data = useTimeline(threadId);
  const { rows, keyAt, hasMore, loadingOlder, status, loadOlder, thread, activeTurn } = data;
  const live = thread ? liveLine(thread, data.childCount) : null;
  const view = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const jumpButton = useRef<HTMLButtonElement>(null);
  const [olderError, setOlderError] = useState<string>();

  // Commands change identity every render; rows read them through a ref so the context stays put.
  const openUrl = useOpenUrl();
  const openEditorCmd = useCommand("host.openInEditor");
  const sendCmd = useCommand("turn.send");
  const links = usePageLinks(threadId);
  const latest = useRef({
    askLink: links.ask,
    openEditorCmd,
    sendCmd,
    checkoutId: thread?.checkoutId ?? null,
    openThread,
  });
  latest.current = {
    askLink: links.ask,
    openEditorCmd,
    sendCmd,
    checkoutId: thread?.checkoutId ?? null,
    openThread,
  };
  const [disclosure] = useState(() => new Disclosure());
  const [viewer] = useState(() => new ViewerState());
  const env = useMemo<TimelineEnv>(() => {
    return {
      threadId,
      get checkoutId() {
        return latest.current.checkoutId;
      },
      openUrl,
      openLink(link: TextLink) {
        if (link.kind === "url") return openUrl(link.target);
        const { checkoutId } = latest.current;
        void latest.current.openEditorCmd.run({
          path: link.target,
          ...(link.line ? { line: link.line } : {}),
          ...(link.column ? { column: link.column } : {}),
          ...(checkoutId ? { checkoutId } : {}),
        });
      },
      openThread: (id: string) => latest.current.openThread?.(id),
      sendMessage: (text: string) => void latest.current.sendCmd.run({ threadId, input: { text } }),
      askLink: (...a) => latest.current.askLink(...a),
      disclosure,
      viewer,
    };
  }, [threadId, openUrl, disclosure, viewer]);

  const canLoadOlder = hasMore && !loadingOlder && status?.phase === "live";
  const older = async (downTo?: number) => {
    setOlderError(undefined);
    try {
      await loadOlder(downTo);
    } catch (err) {
      setOlderError(err instanceof Error ? err.message : String(err));
    }
  };

  const loadMore = canLoadOlder && !olderError ? (downTo?: number) => void older(downTo) : null;
  const scroll = useTranscriptScroll({
    scroller,
    threadId,
    items: data.items,
    rows,
    keyAt,
    live: live?.text ?? null,
    hasMore,
    older: loadMore && (() => loadMore()),
    trim: data.trim,
  });
  const { list, atEnd } = scroll;
  const goTo = {
    threadId,
    rows,
    live: status?.phase === "live",
    hasMore,
    loadOlder: loadMore,
    leave: scroll.leave,
    scrollTo: scroll.scrollTo,
  };
  useScrollToShown(goTo);
  useScrollToPassage(goTo);

  return (
    <TimelineContext value={env}>
      <section ref={view} className={styles.conv} aria-label="Conversation">
        <div
          ref={scroller}
          className={styles.scroll}
          data-conversation-scroll=""
          data-following={atEnd || undefined}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the conversation scrolls with the keyboard
          tabIndex={0}
          {...scroll.handlers}
        >
          <div className={styles.list} style={{ height: scroll.total }}>
            {hasMore && (
              <div className={styles.older} style={{ top: PAD_TOP }}>
                <button
                  type="button"
                  className={styles.olderButton}
                  disabled={!canLoadOlder}
                  onClick={() => older()}
                >
                  {loadingOlder ? "Loading older messages…" : "Load older messages"}
                </button>
                {olderError && (
                  <span role="alert" className={styles.olderError}>
                    {olderError}
                  </span>
                )}
              </div>
            )}
            {list.getVirtualItems().map((v) => {
              const row = rows[v.index];
              return (
                <div
                  key={v.key}
                  data-index={v.index}
                  {...{ [ROW_KEY]: v.key }}
                  ref={list.measureElement}
                  className={styles.row}
                  style={{ transform: `translateY(${v.start}px)` }}
                >
                  <div className={styles.measure}>
                    {row ? (
                      <RowView row={row} />
                    ) : (
                      live && <LiveLine line={live} turn={activeTurn} />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {scroll.count === 0 && status?.phase === "live" && !hasMore && (
            <p className={styles.empty}>
              Nothing here yet. What you send and what the agent does shows up here.
            </p>
          )}
        </div>
        <AgentsAtWork
          threadId={threadId}
          jump={jumpButton}
          onRoom={scroll.takeRoom}
          onOpen={(id) => openThread?.(id, "work")}
          onMore={showAgents}
        />
        <button
          ref={jumpButton}
          type="button"
          className={styles.jump}
          data-shown={!atEnd || undefined}
          aria-hidden={atEnd || undefined}
          tabIndex={atEnd ? -1 : 0}
          onClick={scroll.jump}
        >
          <Icon name="arrowDown" />
          Jump to latest
        </button>
        <FeedbackButton threadId={threadId} view={view} scroller={scroller} />
        <Viewer rows={rows} />
        {links.dialog}
      </section>
    </TimelineContext>
  );
}
