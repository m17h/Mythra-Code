// An agent's chart, diagram, SVG or HTML page in the conversation (decisions/0007, protocol §5.5a). It
// reads as part of the reply: no box, no header, the reply's own column, type and background. What
// it's called, its source and full size are in a small toolbar that comes with the pointer or the
// keyboard, and so does an outline of how far it goes. One that asks for something only Mythra asks (an
// approval, a password) keeps its outline and its label all the time. The frame takes its height from
// the page (a checked postMessage), up to a maximum with "Show all" past it. Content wider than the
// conversation is scaled to fit. Pages and charts are used where they are; a drawing or a diagram is one
// button to full size. A page that tried the network, stopped or came out blank says so, with View
// source and a one-click fix.
import type { VisualKind } from "@mythra/protocol";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { FrameMessage } from "../../visuals/index.ts";
import { stillOf, useTimelineEnv, useViewerOpen } from "../context.ts";
import { Icon, Spinner } from "../icons.tsx";
import { blocksPage, describeBlocked, Frame, harmless, useFrame, useFrameId } from "./Frame.tsx";
import { kindLabel } from "./gallery.ts";
import { StillPicture } from "./StillPicture.tsx";
import styles from "./visuals.module.css";

const MIN_H = 40;
/** Taller than this is cut, with "Show all": a page can't run away with the conversation. */
const INLINE_MAX_H = 1_200;
const DEFAULT_H: Record<string, number> = { chart: 336, mermaid: 240, html: 240, svg: 200 };
/** The content's own size by frame key, so a row scrolled back into view (or opened full size)
 * starts at its real size. `width` is there when it's wider than the conversation, `filled` when it has a
 * background of its own. */
export const contentSizes = new Map<
  string,
  { height: number; width?: number | undefined; filled?: boolean | undefined }
>();

const LOADING: Record<string, string> = {
  html: "Rendering the page…",
  chart: "Drawing the chart…",
  mermaid: "Drawing the diagram…",
};

type Blocked = { url: string; directive: string };

export function VisualFrame({
  frameKey,
  kind,
  title,
  content,
  preferredHeight,
  loadError,
  row = false,
  tools,
  note,
}: {
  frameKey: string;
  kind: VisualKind | string;
  title: string;
  /** null while the content is still being read from its blob. */
  content: string | null;
  preferredHeight?: number | undefined;
  loadError?: string | undefined;
  /** It's a row of its own (`mythra_show`), not a block inside a reply's text. */
  row?: boolean;
  /** More for its toolbar, and a line under it (VisualRow.tsx). */
  tools?: ReactNode;
  note?: ReactNode;
}) {
  const env = useTimelineEnv();
  const open = useViewerOpen(frameKey);
  const frameId = useFrameId();
  const still = stillOf(env, frameKey);
  const built = useFrame(kind, still ? null : content, frameId, title);
  const [size, setSize] = useState(() => contentSizes.get(frameKey));
  const height = size?.height || undefined;
  const media = useRef<HTMLDivElement>(null);
  const room = useWidth(media, size?.width !== undefined);
  const [controls, setControls] = useState(false);
  const [asks, setAsks] = useState(false);
  const [over, setOver] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [mode, setMode] = useState<"light" | "dark">();
  const [blocked, setBlocked] = useState<Blocked>();
  const [scriptError, setScriptError] = useState<string>();
  const [showAll, setShowAll] = useState(false);

  const remember = (now: { height?: number; width?: number | undefined; filled?: boolean }) => {
    const next = { height: 0, ...contentSizes.get(frameKey), ...now };
    contentSizes.set(frameKey, next);
    setSize(next);
  };
  const onMessage = (m: FrameMessage) => {
    if (m.type === "size") {
      if (m.height <= 0) return;
      // Once drawn at its own width it no longer sticks out, so it says no width: keep the widest.
      const wide = Math.max(contentSizes.get(frameKey)?.width ?? 0, m.width ?? 0);
      remember({ height: m.height, width: wide || undefined });
    } else if (m.type === "error") setScriptError((e) => e ?? m.message);
    else if (m.type === "empty") setEmpty(true);
    else if (m.type === "interactive") setControls(true);
    else if (m.type === "filled") remember({ filled: m.on });
    else if (m.type === "pointer") setOver(m.on);
    else if (m.type === "asks") setAsks(true);
    else if (m.type === "mode") setMode(m.mode);
    else if (m.type === "blocked" && !harmless(m)) setBlocked((b) => b ?? m);
  };

  const buildError = built && "error" in built ? built.error : undefined;
  // A chart or diagram that threw drew nothing; a page with an error may still mostly work.
  const failed =
    (still && "error" in still ? still.error : undefined) ??
    loadError ??
    buildError ??
    (kind === "chart" || kind === "mermaid" ? scriptError : undefined);
  const pageBlocked = blocked && blocksPage(blocked) ? blocked : undefined;
  const broken = !!(failed || pageBlocked || empty);
  const label = kindLabel(kind);
  const inPlace = controls || kind === "html" || kind === "chart";
  // Its column is the reply's; the frame reaches a gutter past it on each side.
  // Wider than the conversation: drawn at its own width, then scaled to fit like a picture.
  const wide = size?.width && room ? Math.max(size.width, room) : undefined;
  const scale = wide && room ? room / wide : 1;
  const drawn = Math.max(MIN_H, height ?? preferredHeight ?? DEFAULT_H[kind] ?? 200);
  const natural = Math.ceil(drawn * scale);
  const shown = showAll ? natural : Math.min(natural, INLINE_MAX_H);
  const openFull = () => env.viewer.open(frameKey);
  const openSource = () => env.viewer.open(frameKey, "source");

  return (
    <figure
      className={`${styles.vis} ${styles.native}`}
      aria-label={title}
      data-row={row || undefined}
      data-open={open || undefined}
      data-filled={(still ? !("doc" in still) || still.filled : size?.filled) || undefined}
      data-over={over || undefined}
      data-asks={asks || undefined}
    >
      <div className={styles.page}>
        {!still && (
          <div className={styles.tools} data-share="skip">
            <span className={styles.title} title={title}>
              {title}
            </span>
            <span className={styles.meta}>
              {asks ? "Made by the agent, not a Mythra question" : `${label} by the agent`}
            </span>
            {tools}
            {content !== null && (
              <button
                type="button"
                className={styles.ib}
                aria-label="View source"
                title="View source"
                onClick={openSource}
              >
                <Icon name="code" />
              </button>
            )}
            {!broken && (
              <button
                type="button"
                className={styles.ib}
                aria-label={`Open ${title} full size`}
                title="Full size"
                disabled={content === null}
                onClick={openFull}
              >
                <Icon name="expand" />
              </button>
            )}
          </div>
        )}
        {broken ? (
          <Broken
            {...explain({ label, title, blocked: pageBlocked, failed, scriptError })}
            onSource={content === null ? undefined : openSource}
          />
        ) : still ? (
          <StillPicture still={still} title={title} />
        ) : (
          <div
            ref={media}
            className={styles.media}
            data-visual={frameKey}
            style={{ height: shown }}
          >
            {built && "attrs" in built && (
              <Frame
                attrs={built.attrs}
                frameId={frameId}
                mode={mode}
                interactive={controls}
                className={styles.iframe}
                style={{
                  height: drawn,
                  ...(wide ? { width: wide, transform: `scale(${scale.toFixed(4)})` } : {}),
                }}
                onMessage={onMessage}
              />
            )}
            {height === undefined && (
              <div className={styles.loading}>
                <span className={styles.ld}>
                  <Spinner />
                  {LOADING[kind] ?? "Drawing it…"}
                </span>
              </div>
            )}
            {!inPlace && (
              <button
                type="button"
                className={styles.hit}
                aria-label={`Open ${title} full size`}
                disabled={content === null}
                onClick={openFull}
              />
            )}
          </div>
        )}
        {!broken && !still && natural > INLINE_MAX_H && (
          <button type="button" className={styles.showAll} onClick={() => setShowAll((s) => !s)}>
            <Icon name="chevron" className={showAll ? styles.up : styles.down} />
            {showAll ? "Show less" : "Show all"}
          </button>
        )}
      </div>
      {note}
      {!broken && (scriptError || blocked) && (
        <p className={styles.note}>
          {blocked
            ? `This page tried to load ${describeBlocked(blocked).what} from ${describeBlocked(blocked).host}. Visuals have no network access.`
            : "Its script reported an error: "}
          {!blocked && <code>{scriptError}</code>}
        </p>
      )}
    </figure>
  );
}

/** An element's width, followed while it's needed. */
function useWidth(ref: { current: HTMLElement | null }, needed: boolean): number | undefined {
  const [width, setWidth] = useState<number>();
  useEffect(() => {
    const el = ref.current;
    if (!needed || !el) return;
    const read = () => setWidth(el.clientWidth || undefined);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, needed]);
  return width;
}

type Why = { heading: ReactNode; text: ReactNode; ask: string; fix: string };

/** Why there's nothing to see, and what to ask the agent for. */
function explain(v: {
  label: string;
  title: string;
  blocked: Blocked | undefined;
  failed: string | undefined;
  scriptError: string | undefined;
}): Why {
  const what = v.label.toLowerCase();
  if (v.blocked) {
    const { what: thing, host } = describeBlocked(v.blocked);
    return {
      heading: (
        <>
          Blocked: this page tried to load {thing} from <span className={styles.mono}>{host}</span>
        </>
      ),
      text: "Visuals run without network access, so nothing outside the page can load.",
      ask: `Ask the agent to draw it without ${host}`,
      fix: `Please redraw "${v.title}" without loading anything from ${host}. Visuals have no network access, so put everything it needs inside the page.`,
    };
  }
  const error = v.failed ?? v.scriptError;
  return {
    heading: v.failed ? `This ${what} couldn't be drawn` : `This ${what} came out blank`,
    text: error ? <code>{error}</code> : "It loaded, but there's nothing in it to see.",
    ask: "Ask the agent to fix it",
    fix: `"${v.title}" ${v.failed ? "couldn't be drawn" : "came out blank"}${error ? `: ${error}` : ""}. Please fix it and show it again.`,
  };
}

function Broken({
  heading,
  text,
  ask,
  fix,
  onSource,
}: Why & { onSource: (() => void) | undefined }) {
  const env = useTimelineEnv();
  const [sent, setSent] = useState(false);
  return (
    <div className={styles.blocked}>
      <div className={styles.block}>
        <Icon name="block" size={20} className={styles.blockIcon} />
        <p className={styles.blockTitle}>{heading}</p>
        <p className={styles.blockText}>{text}</p>
        {onSource && (
          <div className={styles.blockActs} data-share="skip">
            <button type="button" className={styles.btn} onClick={onSource}>
              View source
            </button>
            {env.sendMessage && (
              <button
                type="button"
                className={styles.ghost}
                disabled={sent}
                onClick={() => {
                  setSent(true);
                  env.sendMessage?.(fix);
                }}
              >
                {sent ? "Asked" : ask}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
