// An image an agent generated, captured or read (protocol §5.5a, round 3.2 ia.md §1): the same quiet
// frame as a visual, with Copy, Save and Full size in its head. It shows from a blob: URL of a
// checked raster type, never opened as a document. Space is reserved from the engine's width and
// height so the timeline doesn't jump when it decodes, and it is scaled down, never up.
import { useState } from "react";
import { stillOf, useTimelineEnv, useViewerOpen } from "../context.ts";
import { Icon } from "../icons.tsx";
import type { ItemOf } from "../rows.ts";
import { copyImage, imageFileName, useImageBytes } from "./content.ts";
import { imageIcon, imageMeta, imageTitle } from "./gallery.ts";
import styles from "./visuals.module.css";

const INLINE_MAX_H = 640;

/** Copy and Save for an image, in the frame's head and the full-size bar. */
export function useImageActions(item: ItemOf<"image">) {
  const bytes = useImageBytes(item);
  const [copied, setCopied] = useState(false);
  const title = imageTitle(item);
  const copy = () => {
    if (!bytes.value) return;
    void copyImage(bytes.value.blob).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  };
  return { bytes, copied, copy, fileName: imageFileName(item, title) };
}

export function ImageItem({ item }: { item: ItemOf<"image"> }) {
  const env = useTimelineEnv();
  const open = useViewerOpen(item.id);
  const { bytes, copied, copy, fileName } = useImageActions(item);
  const [decoded, setDecoded] = useState(false);
  const title = imageTitle(item);
  const still = stillOf(env, item.id);
  const url = still ? ("src" in still ? still.src : undefined) : bytes.value?.url;
  const error = still ? ("error" in still ? still.error : undefined) : bytes.error;
  const sized = item.width && item.height;

  return (
    <figure className={styles.vis} data-open={open || undefined}>
      <div className={styles.frame}>
        <div className={styles.head}>
          <span className={styles.kindIcon}>
            <Icon name={error ? "block" : imageIcon(item)} />
          </span>
          <span className={styles.title} title={title}>
            {title}
          </span>
          <span className={styles.meta}>{imageMeta(item)}</span>
          <span className={styles.acts}>
            {url &&
              (copied ? (
                <span className={styles.done} role="status">
                  <Icon name="check" />
                  Copied
                </span>
              ) : (
                <button
                  type="button"
                  className={styles.ib}
                  aria-label="Copy image"
                  title="Copy image"
                  onClick={copy}
                >
                  <Icon name="copy" />
                </button>
              ))}
            {url && (
              <a
                className={styles.ib}
                href={url}
                download={fileName}
                aria-label="Save image"
                title="Save image"
              >
                <Icon name="download" />
              </a>
            )}
            <button
              type="button"
              className={styles.ib}
              aria-label={`Open ${title} full size`}
              title="Full size"
              disabled={!url}
              onClick={() => env.viewer.open(item.id)}
            >
              <Icon name="expand" />
            </button>
          </span>
        </div>
        {error ? (
          <div className={styles.blocked}>
            <div className={styles.block}>
              <Icon name="block" size={20} className={styles.blockIcon} />
              <p className={styles.blockTitle}>This image couldn't be loaded</p>
              <p className={styles.blockText}>
                <code>{error}</code>
              </p>
            </div>
          </div>
        ) : (
          <div
            className={`${styles.media} ${styles.kImage}`}
            data-visual={item.id}
            style={
              sized
                ? {
                    aspectRatio: `${item.width} / ${item.height}`,
                    maxHeight: Math.min(item.height ?? 0, INLINE_MAX_H),
                  }
                : { minHeight: url && decoded ? undefined : 160 }
            }
          >
            {url && (
              <img
                src={url}
                alt={item.alt ?? item.caption ?? title}
                width={item.width}
                height={item.height}
                draggable={false}
                decoding="async"
                onLoad={() => setDecoded(true)}
                style={sized ? undefined : { maxHeight: INLINE_MAX_H, height: "auto" }}
              />
            )}
            {!decoded && !still && <div className={styles.loading} />}
            <button
              type="button"
              className={styles.hit}
              aria-label={`Open ${title} full size`}
              disabled={!url}
              onClick={() => env.viewer.open(item.id)}
            />
          </div>
        )}
      </div>
      {item.caption && <figcaption className={styles.cap}>{item.caption}</figcaption>}
    </figure>
  );
}
