// The conversation (M2.8): a virtualized timeline (TanStack Virtual), so a 10,000-item thread costs
// what a short one does. It follows the end while the agent writes, unless the user scrolled up
// (stick.ts); then "Jump to latest" brings it back. Items above that change height keep the reading
// position (the virtualizer's anchoring, measured rows), and older pages load as the top nears.
import type { TextLink } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { useScrollToShown } from "../done-when/reveal.ts";
import { FeedbackButton } from "../feedback/FeedbackButton.tsx";
import { useScrollToPassage } from "../feedback/reveal.ts";
import { Disclosure, TimelineContext, type TimelineEnv, Viewer as ViewerState } from "./context.ts";
import { Icon } from "./icons.tsx";
import { LiveLine, liveLine } from "./LiveLine.tsx";
import { RowView } from "./RowView.tsx";
import type { Row } from "./rows.ts";
import { initialStick, type StickEvent, stick } from "./stick.ts";
import styles from "./timeline.module.css";
import { ROW_KEY, useKeepSelected } from "./useKeepSelected.ts";
import { useTimeline } from "./useTimeline.ts";
import { usePageLinks } from "./visuals/PageLinks.tsx";
import { Viewer } from "./visuals/Viewer.tsx";

/** Column padding (screens.md: the column starts 32 px under the toolbar), and the older control. */
const PAD_TOP = 32;
const PAD_END = 24;
const OLDER_H = 44;
/** Start loading the previous page this far from the top. */
const OLDER_AT = 800;

const ESTIMATE: Record<Row["kind"] | "live", number> = {
  user: 72,
  run: 34,
  text: 140,
  visual: 260,
  updated: 36,
  image: 320,
  notice: 36,
  request: 36,
  report: 36,
  agents: 64,
  native: 36,
  launched: 36,
  ended: 40,
  unknown: 36,
  live: 36,
};

export function Timeline({
  threadId,
  openThread,
}: {
  threadId: ThreadId;
  /** Opens another thread (a sub-agent's) in the main window. */
  openThread?: (threadId: string) => void;
}) {
  const data = useTimeline(threadId);
  const { rows, keyAt, hasMore, loadingOlder, status, loadOlder, thread, activeTurn } = data;
  const live = thread ? liveLine(thread, data.childCount) : null;
  const count = rows.length + (live ? 1 : 0);
  const view = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [olderError, setOlderError] = useState<string>();

  // Commands change identity every render; rows read them through a ref so the context stays put.
  const openUrlCmd = useCommand("host.openUrl");
  const openEditorCmd = useCommand("host.openInEditor");
  const sendCmd = useCommand("turn.send");
  const links = usePageLinks(threadId);
  const latest = useRef({
    askLink: links.ask,
    openUrlCmd,
    openEditorCmd,
    sendCmd,
    checkoutId: thread?.checkoutId ?? null,
    openThread,
  });
  latest.current = {
    askLink: links.ask,
    openUrlCmd,
    openEditorCmd,
    sendCmd,
    checkoutId: thread?.checkoutId ?? null,
    openThread,
  };
  const [disclosure] = useState(() => new Disclosure());
  const [viewer] = useState(() => new ViewerState());
  const env = useMemo<TimelineEnv>(() => {
    const openUrl = (url: string) => {
      if (/^https?:\/\//i.test(url)) void latest.current.openUrlCmd.run({ url });
    };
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
  }, [threadId, disclosure, viewer]);

  const list = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => ESTIMATE[rows[i]?.kind ?? "live"],
    getItemKey: keyAt,
    paddingStart: PAD_TOP + (hasMore ? OLDER_H : 0),
    paddingEnd: PAD_END,
    anchorTo: "end",
    overscan: 6,
    rangeExtractor: useKeepSelected(scroller, keyAt),
    initialOffset: () => Number.MAX_SAFE_INTEGER,
  });

  // Stick to the end (stick.ts). The state lives in a ref for the scroll handlers; React only needs
  // to know when "Jump to latest" shows.
  const stickRef = useRef(initialStick);
  const [stuck, setStuck] = useState(true);
  const lastTop = useRef(0);
  const dispatch = (e: StickEvent) => {
    const next = stick(stickRef.current, e);
    stickRef.current = next;
    setStuck(next.stuck);
  };
  const toEnd = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  const total = list.getTotalSize();
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-runs whenever the content grows or changes
  useLayoutEffect(() => {
    if (stickRef.current.stuck) toEnd();
  }, [total, rows, live?.text]);
  // A smaller view (the drawer opening, the window shrinking) changes no content, so the effect
  // above doesn't run and the browser keeps the top in place: keep the end in view if it was.
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stickRef.current.stuck) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const up = () => dispatch({ type: "pointer", down: false });
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  });

  const canLoadOlder = hasMore && !loadingOlder && status?.phase === "live";
  const older = async () => {
    setOlderError(undefined);
    try {
      await loadOlder();
    } catch (err) {
      setOlderError(err instanceof Error ? err.message : String(err));
    }
  };

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    dispatch({
      type: "scroll",
      metrics: { top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight },
      previousTop: lastTop.current,
    });
    lastTop.current = el.scrollTop;
    if (el.scrollTop < OLDER_AT && canLoadOlder && !olderError) void older();
  };

  const goTo = {
    threadId,
    rows,
    hasMore,
    loadOlder: canLoadOlder && !olderError ? () => void older() : null,
    leave: () => {
      dispatch({ type: "leave" });
      // Nothing to scroll in a short thread: then it's still at the end, and follows it again.
      requestAnimationFrame(onScroll);
    },
    scrollTo: (i: number) => list.scrollToIndex(i, { align: "center" }),
  };
  useScrollToShown(goTo);
  useScrollToPassage(goTo);

  const jump = () => {
    dispatch({ type: "jump" });
    if (count) list.scrollToIndex(count - 1, { align: "end" });
    requestAnimationFrame(toEnd);
  };

  return (
    <TimelineContext value={env}>
      <section ref={view} className={styles.conv} aria-label="Conversation">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the handlers only watch for scrolling up */}
        <div
          ref={scroller}
          className={styles.scroll}
          data-conversation-scroll=""
          data-following={stuck || undefined}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the conversation scrolls with the keyboard
          tabIndex={0}
          onScroll={onScroll}
          onWheel={(e) => dispatch({ type: "wheel", deltaY: e.deltaY })}
          onKeyDown={(e) => dispatch({ type: "key", key: e.key })}
          onPointerDown={(e) => {
            // Only a press on the scroller itself (its scrollbar), not on a row's buttons.
            if (e.target === e.currentTarget) dispatch({ type: "pointer", down: true });
          }}
        >
          <div className={styles.list} style={{ height: total }}>
            {hasMore && (
              <div className={styles.older} style={{ top: PAD_TOP }}>
                <button
                  type="button"
                  className={styles.olderButton}
                  disabled={!canLoadOlder}
                  onClick={older}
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
          {count === 0 && status?.phase === "live" && !hasMore && (
            <p className={styles.empty}>
              Nothing here yet. What you send and what the agent does shows up here.
            </p>
          )}
        </div>
        <button
          type="button"
          className={styles.jump}
          data-shown={!stuck || undefined}
          aria-hidden={stuck || undefined}
          tabIndex={stuck ? -1 : 0}
          onClick={jump}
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
