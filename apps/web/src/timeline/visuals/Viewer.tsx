// Full size (round 3.2 ia.md §1): one click on a visual grows its stage out of the frame until it
// fills the window, and Esc shrinks it back into the same frame. While it's open the inline frame
// shows empty, so the visual is never in two places. ← and → step through every visual in the
// thread. It's a modal of its own in <body>, with the app under it inert and Tab kept inside. Not a
// native modal <dialog>: the top layer would cover the window's caption buttons on Windows.
import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { motionReduced } from "../../theme/tokens.ts";
import { useTimelineEnv, useViewer, type ViewerTarget } from "../context.ts";
import { Icon } from "../icons.tsx";
import type { Row } from "../rows.ts";
import { useKeepWhole } from "../useTranscriptWindow.ts";
import { galleryOf, inGallery } from "./gallery.ts";
import { ImageView, VisualView } from "./ViewerStage.tsx";
import styles from "./viewer.module.css";

export function Viewer({ rows }: { rows: readonly Row[] }) {
  const target = useViewer();
  return target ? <Open rows={rows} target={target} /> : null;
}

function token(name: string, fallback: number): number {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? (v.endsWith("s") && !v.endsWith("ms") ? n * 1000 : n) : fallback;
}
const easing = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), iframe, [tabindex]:not([tabindex="-1"])';

/** The transform that puts the stage exactly on the inline frame, or null when that's not on screen. */
function fromFrame(media: HTMLElement, key: string): { src: HTMLElement; t: string } | null {
  const src = document.querySelector<HTMLElement>(`[data-visual="${CSS.escape(key)}"]`);
  if (!src || media.dataset.tab === "source") return null;
  const a = src.getBoundingClientRect();
  if (a.bottom < 0 || a.top > innerHeight || a.width === 0) return null;
  const b = media.getBoundingClientRect();
  if (b.width === 0) return null;
  const dx = a.left + a.width / 2 - (b.left + b.width / 2);
  const dy = a.top + a.height / 2 - (b.top + b.height / 2);
  return {
    src,
    t: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${(a.width / b.width).toFixed(4)})`,
  };
}

function Open({ rows, target }: { rows: readonly Row[]; target: ViewerTarget }) {
  const { viewer, threadId } = useTimelineEnv();
  // Its arrows step through every visual loaded.
  useKeepWhole(threadId, true);
  const gallery = useMemo(() => galleryOf(rows), [rows]);
  const found = inGallery(gallery, target.key);
  const { index, entry } = found ?? { index: -1, entry: undefined };
  const dialog = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLDivElement>(null);
  const closing = useRef(false);

  useEffect(() => {
    if (!entry) viewer.close();
  }, [entry, viewer]);

  // Open: the scrim fades in and the stage grows out of the frame in the conversation. Runs once:
  // stepping and tab changes swap in place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the open motion plays once
  useLayoutEffect(() => {
    const d = dialog.current;
    if (!d) return;
    const opener = document.activeElement;
    const app = document.getElementById("root");
    const wasInert = app?.inert ?? false;
    d.focus({ preventScroll: true });
    if (app) app.inert = true;
    const m = media.current;
    const scrim = d.querySelector<HTMLElement>("[data-scrim]");
    const d3 = token("--dur-3", 200);
    const d4 = token("--dur-4", 280);
    scrim?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d3, easing: "ease-out" });
    for (const c of d.querySelectorAll<HTMLElement>("[data-chrome]"))
      c.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: d3,
        delay: d3 / 2,
        fill: "backwards",
      });
    const f = m && !motionReduced() ? fromFrame(m, target.key) : null;
    if (m && f)
      m.animate([{ transform: f.t }, { transform: "none" }], {
        duration: d4 * 1.25,
        easing: easing("--ease-glide", "cubic-bezier(0.2, 0.8, 0.2, 1)"),
      });
    else m?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: d3 });
    return () => {
      if (app) app.inert = wasInert;
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, []);

  /** Esc, Close or the backdrop: shrink back into the frame, then close. */
  const close = () => {
    const d = dialog.current;
    const m = media.current;
    if (closing.current || !d) return;
    closing.current = true;
    const d3 = token("--dur-3", 200);
    const f = m && !motionReduced() ? fromFrame(m, target.key) : null;
    const done = () => viewer.close();
    d.querySelector<HTMLElement>("[data-scrim]")?.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: d3,
      fill: "forwards",
    });
    for (const c of d.querySelectorAll<HTMLElement>("[data-chrome]"))
      c.animate([{ opacity: 1 }, { opacity: 0 }], { duration: d3 / 2, fill: "forwards" });
    const a = m?.animate(
      f
        ? [{ transform: "none" }, { transform: f.t }]
        : [{ opacity: 1 }, { opacity: 0, transform: motionReduced() ? "none" : "scale(0.97)" }],
      {
        duration: f ? token("--dur-4", 280) : d3,
        easing: easing("--ease-glide", "ease-in-out"),
        fill: "forwards",
      },
    );
    if (a) a.finished.then(done, done);
    else done();
  };

  const step = (by: number) => {
    const next = gallery[index + by];
    if (!next) return;
    // At the last one the button pressed turns off and drops focus, and the keys with it.
    if (!gallery[index + 2 * by]) dialog.current?.focus({ preventScroll: true });
    viewer.open(next.key);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "Tab") {
      const all = [...(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      const first = all[0];
      const last = all.at(-1);
      const at = document.activeElement;
      if (!first || !last) return e.preventDefault();
      if (e.shiftKey && (at === first || at === dialog.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }
    if ((e.target as HTMLElement).closest("input, textarea, [contenteditable]")) return;
    if (e.key === "ArrowLeft") step(-1);
    else if (e.key === "ArrowRight") step(1);
  };

  if (!entry) return null;
  const pager = (
    <div className={styles.pager} data-chrome>
      <button
        type="button"
        className={styles.ib}
        aria-label="Previous visual"
        title="Previous · ←"
        disabled={index === 0}
        onClick={() => step(-1)}
      >
        <Icon name="chevronLeft" size={16} />
      </button>
      <span className={styles.num}>
        {index + 1} of {gallery.length}
      </span>
      <button
        type="button"
        className={styles.ib}
        aria-label="Next visual"
        title="Next · →"
        disabled={index === gallery.length - 1}
        onClick={() => step(1)}
      >
        <Icon name="chevron" size={16} />
      </button>
    </div>
  );
  const closeButton = (
    <button type="button" className={styles.close} onClick={close}>
      <Icon name="x" />
      Close
      <kbd className={styles.kbd}>Esc</kbd>
    </button>
  );
  const shell = { mediaRef: media, pager, closeButton, onBackdrop: close };
  return createPortal(
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={entry.type === "image" ? (entry.item.title ?? "Image") : entry.title}
      tabIndex={-1}
      className={styles.lb}
      onKeyDown={onKey}
    >
      <div className={styles.scrim} data-scrim />
      {entry.type === "image" ? (
        <ImageView key={entry.key} entry={entry} {...shell} />
      ) : (
        <VisualView key={entry.key} entry={entry} tab={target.tab} {...shell} />
      )}
    </div>,
    document.body,
  );
}
