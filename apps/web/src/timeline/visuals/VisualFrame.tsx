// An agent's chart, diagram, SVG or HTML page in the conversation (decisions/0007, protocol §5.5a,
// round 3.2 ia.md §1): a quiet frame with a head (kind icon, title, kind and one fact, Source and
// Full size) over the visual itself. The whole picture is one button to full size. The frame takes
// its height from the page (a checked postMessage), up to a maximum with "Show all" past it. A page
// that tried the network says so, with View source and a one-click fix.
import type { VisualKind } from "@mythra/protocol";
import { useState } from "react";
import type { FrameMessage } from "../../visuals/index.ts";
import { stillOf, useTimelineEnv, useViewerOpen } from "../context.ts";
import { Icon, Spinner } from "../icons.tsx";
import { blocksPage, describeBlocked, Frame, useFrame, useFrameId } from "./Frame.tsx";
import { kindIcon, kindLabel, visualMeta } from "./gallery.ts";
import { StillPicture } from "./StillPicture.tsx";
import styles from "./visuals.module.css";

const MIN_H = 40;
export const INLINE_MAX_H = 640;
const DEFAULT_H: Record<string, number> = { chart: 336, mermaid: 240, html: 240, svg: 200 };
/** The content's own height by frame key, so a row scrolled back into view (or opened full size)
 * starts at its real height. */
export const contentHeights = new Map<string, number>();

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
}: {
  frameKey: string;
  kind: VisualKind | string;
  title: string;
  /** null while the content is still being read from its blob. */
  content: string | null;
  preferredHeight?: number | undefined;
  loadError?: string | undefined;
}) {
  const env = useTimelineEnv();
  const open = useViewerOpen(frameKey);
  const frameId = useFrameId();
  const still = stillOf(env, frameKey);
  const built = useFrame(kind, still ? null : content, frameId, title);
  const [height, setHeight] = useState<number | undefined>(() => contentHeights.get(frameKey));
  const [blocked, setBlocked] = useState<Blocked>();
  const [scriptError, setScriptError] = useState<string>();
  const [showAll, setShowAll] = useState(false);

  const onMessage = (m: FrameMessage) => {
    if (m.type === "size") {
      if (m.height <= 0) return;
      contentHeights.set(frameKey, m.height);
      setHeight(m.height);
    } else if (m.type === "error") setScriptError(m.message);
    else setBlocked((b) => b ?? m);
  };

  const buildError = built && "error" in built ? built.error : undefined;
  // A chart or diagram that threw drew nothing; a page with an error may still mostly work.
  const failed =
    (still && "error" in still ? still.error : undefined) ??
    loadError ??
    buildError ??
    (kind === "chart" || kind === "mermaid" ? scriptError : undefined);
  const pageBlocked = blocked && blocksPage(blocked) ? blocked : undefined;
  const broken = !!(failed || pageBlocked);
  const label = kindLabel(kind);
  const meta = broken ? `${label} · didn't load` : visualMeta(kind, content ?? undefined);
  const natural = Math.max(MIN_H, height ?? preferredHeight ?? DEFAULT_H[kind] ?? 200);
  const shown = showAll ? natural : Math.min(natural, INLINE_MAX_H);
  const openFull = () => env.viewer.open(frameKey);
  const openSource = () => env.viewer.open(frameKey, "source");

  return (
    <figure className={styles.vis} data-open={open || undefined}>
      <div className={styles.frame}>
        <div className={styles.head}>
          <span className={styles.kindIcon}>
            <Icon name={broken ? "block" : kindIcon(kind)} />
          </span>
          <span className={styles.title} title={title}>
            {title}
          </span>
          <span className={styles.meta}>{meta}</span>
          <span className={styles.acts}>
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
          </span>
        </div>
        {pageBlocked ? (
          <BlockedPanel title={title} blocked={pageBlocked} onSource={openSource} />
        ) : failed ? (
          <div className={styles.blocked}>
            <div className={styles.block}>
              <Icon name="block" size={20} className={styles.blockIcon} />
              <p className={styles.blockTitle}>This {label.toLowerCase()} couldn't be drawn</p>
              <p className={styles.blockText}>
                <code>{failed}</code>
              </p>
              {content !== null && (
                <div className={styles.blockActs} data-share="skip">
                  <button type="button" className={styles.btn} onClick={openSource}>
                    View source
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : still ? (
          <StillPicture still={still} title={title} />
        ) : (
          <div className={styles.media} data-visual={frameKey} style={{ height: shown }}>
            {built && "attrs" in built && (
              <Frame
                attrs={built.attrs}
                frameId={frameId}
                className={styles.iframe}
                style={{ height: natural }}
                onMessage={onMessage}
              />
            )}
            {height === undefined && (
              <div className={styles.loading}>
                <div className={styles.sk}>
                  <i />
                  <i />
                  <i />
                </div>
                <span className={styles.ld}>
                  <Spinner />
                  {LOADING[kind] ?? "Drawing it…"}
                </span>
              </div>
            )}
            <button
              type="button"
              className={styles.hit}
              aria-label={`Open ${title} full size`}
              disabled={content === null}
              onClick={openFull}
            />
          </div>
        )}
        {!broken && !still && natural > INLINE_MAX_H && (
          <button type="button" className={styles.showAll} onClick={() => setShowAll((s) => !s)}>
            <Icon name="chevron" className={showAll ? styles.up : styles.down} />
            {showAll ? "Show less" : "Show all"}
          </button>
        )}
      </div>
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

function BlockedPanel({
  title,
  blocked,
  onSource,
}: {
  title: string;
  blocked: Blocked;
  onSource: () => void;
}) {
  const env = useTimelineEnv();
  const [sent, setSent] = useState(false);
  const { what, host } = describeBlocked(blocked);
  const fix = `Please redraw "${title}" without loading anything from ${host}. Visuals have no network access, so put everything it needs inside the page.`;
  return (
    <div className={styles.blocked}>
      <div className={styles.block}>
        <Icon name="block" size={20} className={styles.blockIcon} />
        <p className={styles.blockTitle}>
          Blocked: this page tried to load {what} from <span className={styles.mono}>{host}</span>
        </p>
        <p className={styles.blockText}>
          Visuals run without network access, so nothing outside the page can load.
        </p>
        <div className={styles.blockActs}>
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
              {sent ? "Asked" : `Ask the agent to draw it without ${host}`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
