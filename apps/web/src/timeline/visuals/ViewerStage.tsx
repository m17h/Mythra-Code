// What the full-size view shows for each kind. The stage keeps the visual's own shape, as large as
// the window allows: an image never past its own pixels; a page drawn at the width it was written
// for (the conversation's) and scaled up, so it doesn't reflow; a chart redrawn at the stage's size.
import { type ReactNode, type RefObject, useMemo, useState, useSyncExternalStore } from "react";
import { useTimelineEnv } from "../context.ts";
import { Icon } from "../icons.tsx";
import { useVisualContent } from "./content.ts";
import { blocksPage, describeBlocked, Frame, useFrame, useFrameId } from "./Frame.tsx";
import {
  type GalleryEntry,
  imageIcon,
  imageMeta,
  imageTitle,
  kindIcon,
  visualMeta,
} from "./gallery.ts";
import { useImageActions } from "./ImageItem.tsx";
import { Layout } from "./ViewerLayout.tsx";
import { contentHeights } from "./VisualFrame.tsx";
import styles from "./viewer.module.css";

type Shell = {
  mediaRef: RefObject<HTMLDivElement | null>;
  pager: ReactNode;
  closeButton: ReactNode;
  onBackdrop: () => void;
};

const subscribeResize = (l: () => void) => {
  addEventListener("resize", l);
  return () => removeEventListener("resize", l);
};
/** The room the stage has: the window less the bar, the footer and the body's padding. */
function useRoom(): { w: number; h: number } {
  const key = useSyncExternalStore(subscribeResize, () => `${innerWidth}x${innerHeight}`);
  const [w = 0, h = 0] = key.split("x").map(Number);
  return { w: Math.max(200, w - 96), h: Math.max(160, h - 52 - 64 - 40) };
}

function fit(aspect: number, room: { w: number; h: number }, capW: number) {
  let w = Math.min(room.w, capW);
  let h = w / aspect;
  if (h > room.h) {
    h = room.h;
    w = h * aspect;
  }
  return { w: Math.round(w), h: Math.round(h) };
}

function CopyButton({ label, copy }: { label: string; copy: () => Promise<void> | void }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={styles.ghost}
      onClick={() =>
        void Promise.resolve(copy()).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        })
      }
    >
      <Icon name={copied ? "check" : "copy"} />
      {copied ? "Copied" : label}
    </button>
  );
}

export function ImageView({
  entry,
  ...shell
}: { entry: GalleryEntry & { type: "image" } } & Shell) {
  const item = entry.item;
  const { bytes, copy, fileName } = useImageActions(item);
  const [natural, setNatural] = useState<{ w: number; h: number }>();
  const room = useRoom();
  const w = item.width ?? natural?.w ?? 800;
  const h = item.height ?? natural?.h ?? 600;
  const stage = fit(w / h, room, w);
  const title = imageTitle(item);
  return (
    <Layout
      {...shell}
      icon={<Icon name={imageIcon(item)} size={16} />}
      title={title}
      meta={imageMeta(item)}
      actions={
        bytes.value && (
          <>
            <CopyButton label="Copy" copy={copy} />
            <a className={styles.ghost} href={bytes.value.url} download={fileName}>
              <Icon name="download" />
              Save
            </a>
          </>
        )
      }
      caption={item.caption}
      where={item.blob.name ? <span className={styles.mono}>{item.blob.name}</span> : null}
      stage={
        <div
          ref={shell.mediaRef}
          className={`${styles.media} ${styles.kImage}`}
          style={{ width: stage.w, height: stage.h }}
        >
          {bytes.value && (
            <img
              src={bytes.value.url}
              alt={item.alt ?? item.caption ?? title}
              onLoad={(e) =>
                setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
              }
            />
          )}
        </div>
      }
    />
  );
}

const WHERE: Record<string, string> = {
  html: "Sandboxed: no network, no access to Mythra",
  svg: "Sandboxed: no network, no access to Mythra",
  chart: "Drawn by Mythra from the agent's chart spec",
  mermaid: "Drawn by Mythra from the agent's Mermaid source",
};

export function VisualView({
  entry,
  tab,
  ...shell
}: { entry: GalleryEntry & { type: "visual" }; tab: "preview" | "source" } & Shell) {
  const { viewer } = useTimelineEnv();
  const loaded = useVisualContent(entry.item);
  const content = entry.content ?? loaded.value ?? null;
  const room = useRoom();
  const tabs = (
    <div className={styles.seg} role="tablist" aria-label="Show">
      {(["preview", "source"] as const).map((t) => (
        <button
          key={t}
          type="button"
          role="tab"
          aria-selected={tab === t}
          onClick={() => viewer.open(entry.key, t)}
        >
          {t === "preview" ? "Preview" : "Source"}
        </button>
      ))}
    </div>
  );
  return (
    <Layout
      {...shell}
      icon={<Icon name={kindIcon(entry.kind)} size={16} />}
      title={entry.title}
      meta={visualMeta(entry.kind, content ?? undefined)}
      tabs={tabs}
      actions={
        tab === "source" &&
        content !== null && (
          <CopyButton label="Copy source" copy={() => navigator.clipboard.writeText(content)} />
        )
      }
      where={WHERE[entry.kind] ?? ""}
      stage={
        tab === "source" ? (
          <div
            ref={shell.mediaRef}
            data-tab="source"
            className={`${styles.media} ${styles.src}`}
            style={{ width: Math.min(room.w, 920), height: room.h }}
          >
            <Source text={content ?? loaded.error ?? "Loading…"} />
          </div>
        ) : (
          <Preview entry={entry} content={content} room={room} mediaRef={shell.mediaRef} />
        )
      }
    />
  );
}

function Preview({
  entry,
  content,
  room,
  mediaRef,
}: {
  entry: GalleryEntry & { type: "visual" };
  content: string | null;
  room: { w: number; h: number };
  mediaRef: RefObject<HTMLDivElement | null>;
}) {
  const frameId = useFrameId();
  // The width it was drawn at in the conversation, and its own height there.
  const [base] = useState(() => {
    const inline = document.querySelector<HTMLElement>(`[data-visual="${CSS.escape(entry.key)}"]`);
    return { w: inline?.clientWidth || 720, h: contentHeights.get(entry.key) ?? 400 };
  });
  const [h0, setH0] = useState(base.h);
  const [blocked, setBlocked] = useState<string>();
  const chart = entry.kind === "chart";
  // A chart is redrawn at the stage's size; anything else is drawn at its own width and scaled.
  const scale = Math.min(room.w / base.w, room.h / h0, 2.5);
  const stage = chart
    ? fit(base.w / base.h, room, 1080)
    : { w: Math.round(base.w * scale), h: Math.round(h0 * scale) };
  const built = useFrame(entry.kind, content, frameId, entry.title, chart ? stage.h : undefined);
  const error = blocked ?? (built && "error" in built ? built.error : undefined);
  return (
    <div ref={mediaRef} className={styles.media} style={{ width: stage.w, height: stage.h }}>
      {error ? (
        <p className={styles.error}>{error}</p>
      ) : (
        built &&
        "attrs" in built && (
          <Frame
            attrs={built.attrs}
            frameId={frameId}
            className={styles.iframe}
            style={
              chart
                ? { width: stage.w, height: stage.h }
                : { width: base.w, height: h0, transform: `scale(${scale.toFixed(4)})` }
            }
            onMessage={(m) => {
              if (!chart && m.type === "size" && m.height > 0) setH0(m.height);
              if (m.type === "blocked" && blocksPage(m)) {
                const b = describeBlocked(m);
                setBlocked(`Blocked: this page tried to load ${b.what} from ${b.host}.`);
              }
            }}
          />
        )
      )}
    </div>
  );
}

/** The source with line numbers; plain until Shiki is wired. */
function Source({ text }: { text: string }) {
  const lines = useMemo(() => text.split("\n"), [text]);
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take keyboard focus
    <pre className={styles.source} tabIndex={0}>
      <code>
        {lines.map((l, n) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
          <span key={n} className={styles.ln}>
            <span className={styles.g}>{n + 1}</span>
            <span className={styles.x}>{l || " "}</span>
          </span>
        ))}
      </code>
    </pre>
  );
}
