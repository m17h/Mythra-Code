import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import type { ExtraProps } from "react-markdown";
import { Globe, ImageIcon, ImageOff } from "lucide-react";
import { classifyMarkdownImageSource, imageDisplayName, type MarkdownImageSource } from "../lib/markdownImageSource";
import { ImagePreviewDialog } from "./MessageImagePreview";
import { useTimelineEnvironment } from "./TimelineEnvironment";
import { TimelineProjectRoot } from "./TimelineProjectRoot";
import "./MarkdownImage.css";

type Reader = (path: string, root: string) => Promise<Blob>;
type Shared = { url: Promise<string>; users: number };

/**
 * Images that ask for the same file while it is being read share that read
 * and its object URL, which is revoked once none of them shows it. A finished
 * read is never handed to a later image: the agent may have rewritten the
 * file at the same path, and a new reply must show the file as it is now.
 */
const reading = new Map<string, Shared>();

function acquireFile(read: Reader, path: string, root: string): { url: Promise<string>; release: () => void } {
  const key = `${root}\u0000${path}`;
  let entry = reading.get(key);
  if (!entry) {
    const created: Shared = { url: read(path, root).then((blob) => URL.createObjectURL(blob)), users: 0 };
    const settle = () => { if (reading.get(key) === created) reading.delete(key); };
    created.url.then(settle, settle);
    reading.set(key, created);
    entry = created;
  }
  const current = entry;
  current.users += 1;
  let released = false;
  return {
    url: current.url,
    release: () => {
      if (released) return;
      released = true;
      current.users -= 1;
      if (current.users > 0) return;
      if (reading.get(key) === current) reading.delete(key);
      void current.url.then((url) => URL.revokeObjectURL(url), () => undefined);
    },
  };
}

function errorText(error: unknown): string {
  const text = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  return text.trim() || "The image could not be read.";
}

/** What the error state names as the source; long inline data stays short. */
function shownSource(source: MarkdownImageSource, raw: string): string {
  if (source.kind === "file") return source.path;
  if (/^data:/i.test(raw)) return `${raw.slice(0, Math.max(0, raw.indexOf(",")) || 24)},…`;
  return raw;
}

function webHost(url: string): string {
  try { return new URL(url).host || url; } catch { return url; }
}

type Load = { status: "loading" | "ready"; url: string } | { status: "resolving" } | { status: "remote"; url: string } | { status: "error"; reason: string };

/**
 * Settings › General "Load web images automatically" (on unless turned off).
 * Off, a web image waits for a click: fetching it tells that site this
 * computer's address, and a model can write anything into the address,
 * including text from the chat.
 */
let autoLoadWebImages = true;
const autoLoadListeners = new Set<() => void>();
export function setAutoLoadWebImages(enabled: boolean) {
  if (autoLoadWebImages === enabled) return;
  autoLoadWebImages = enabled;
  autoLoadListeners.forEach((listener) => listener());
}
function subscribeAutoLoad(listener: () => void) {
  autoLoadListeners.add(listener);
  return () => { autoLoadListeners.delete(listener); };
}
const autoLoadSnapshot = () => autoLoadWebImages;

/** Web images the person chose to load in this session while the setting is off. */
const loadedWebImages = new Set<string>();

function initialLoad(source: MarkdownImageSource, autoLoad: boolean): Load {
  if (source.kind === "web") return autoLoad || loadedWebImages.has(source.url) ? { status: "loading", url: source.url } : { status: "remote", url: source.url };
  if (source.kind === "inline") return { status: "loading", url: source.url };
  if (source.kind === "unsupported") return { status: "error", reason: source.reason };
  return { status: "resolving" };
}

/**
 * A Markdown image: `data:image/…` sources load directly; an `https://` one
 * loads directly unless the person turned automatic web images off, when it
 * shows its site and loads on a click (see `autoLoadWebImages`); a
 * local file (absolute, `file://`, `~/`, or relative to the thread's folder)
 * is read through the environment, so another device's transcript names it
 * instead of reading this computer's disk. Click opens the image viewer,
 * except inside a link (`linked`), where the image is plain and the link
 * takes the click. Renders phrasing content only, since Markdown places
 * images inside `<p>`.
 */
export function MarkdownImage({ src, alt, title, linked = false }: ComponentProps<"img"> & ExtraProps & { linked?: boolean }) {
  const raw = typeof src === "string" ? src : "";
  const read = useTimelineEnvironment().readImageFile;
  const root = useContext(TimelineProjectRoot);
  const source = useMemo(() => classifyMarkdownImageSource(raw), [raw]);
  const autoLoad = useSyncExternalStore(subscribeAutoLoad, autoLoadSnapshot);
  const [load, setLoad] = useState<Load>(() => initialLoad(source, autoLoad));
  const [dialogHost, setDialogHost] = useState<Element | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const filePath = source.kind === "file" ? source.path : null;
  const relative = source.kind === "file" && source.relative;
  const fileRoot = relative ? root : "";

  useEffect(() => {
    setDialogHost(null);
    if (filePath === null) {
      // Keep a load that already finished for this same address.
      setLoad((current) => (current.status === "loading" || current.status === "ready") && (source.kind === "web" || source.kind === "inline") && current.url === source.url ? current : initialLoad(source, autoLoad));
      return;
    }
    if (!read) {
      setLoad({ status: "error", reason: "This image is a file on the computer that ran the agent, so it can't be shown here." });
      return;
    }
    if (relative && !fileRoot) {
      setLoad({ status: "error", reason: "This relative image path has no project folder to be read from." });
      return;
    }
    let current = true;
    setLoad({ status: "resolving" });
    const handle = acquireFile(read, filePath, fileRoot);
    handle.url.then(
      (url) => { if (current) setLoad({ status: "loading", url }); },
      (error: unknown) => { if (current) setLoad({ status: "error", reason: errorText(error) }); },
    );
    return () => { current = false; handle.release(); };
  }, [source, filePath, relative, fileRoot, read, autoLoad]);

  const collapse = useCallback(() => setDialogHost(null), []);
  const altText = alt?.trim() ?? "";
  const titleText = typeof title === "string" ? title.trim() : "";
  const name = altText || titleText || imageDisplayName(source, raw);
  const caption = titleText || altText;

  if (load.status === "error") {
    return <span className="md-image md-image-error">
      <ImageOff size={16} aria-hidden="true" />
      <span className="md-image-error-copy">
        <span className="md-image-error-title">{altText || "Image unavailable"}</span>
        <span className="md-image-error-reason">{load.reason}</span>
        {raw && <span className="md-image-error-source" title={source.kind === "file" ? source.path : raw}>{shownSource(source, raw)}</span>}
      </span>
    </span>;
  }

  if (load.status === "remote") {
    const host = webHost(load.url);
    const remoteUrl = load.url;
    return <span className="md-image md-image-error md-image-remote">
      <ImageIcon size={16} aria-hidden="true" />
      <span className="md-image-error-copy">
        <span className="md-image-error-title">{altText || "Web image"}</span>
        <span className="md-image-error-source" title={remoteUrl}><Globe size={11} aria-hidden="true" />{host}</span>
      </span>
      <button
        type="button"
        className="md-image-load"
        title={`Load from ${host}`}
        onClick={(event) => {
          // Inside a link, this click loads the image instead of opening the link.
          event.preventDefault();
          event.stopPropagation();
          loadedWebImages.add(remoteUrl);
          setLoad({ status: "loading", url: remoteUrl });
        }}
      >Load image</button>
    </span>;
  }

  const url = load.status === "resolving" ? "" : load.url;
  const ready = load.status === "ready";
  const image = <>
    {url && <img
      src={url}
      alt={altText}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      draggable={false}
      onLoad={() => setLoad((current) => current.status === "loading" && current.url === url ? { status: "ready", url } : current)}
      onError={() => setLoad((current) => current.status !== "error" && "url" in current && current.url === url
        ? { status: "error", reason: source.kind === "web" ? "The image could not be loaded from the web." : "The image could not be decoded." }
        : current)}
    />}
    {!ready && <span className="md-image-placeholder" aria-hidden="true"><ImageIcon size={18} /></span>}
  </>;
  if (linked) {
    return <span className={`md-image${ready ? "" : " loading"}`}>
      <span className="md-image-button">{image}</span>
      {caption && <span className="md-image-caption">{caption}</span>}
    </span>;
  }
  return <span className={`md-image${ready ? "" : " loading"}`}>
    <button
      type="button"
      ref={triggerRef}
      className="md-image-button"
      aria-label={ready ? `Expand image: ${name}` : `Loading image: ${name}`}
      aria-haspopup="dialog"
      aria-busy={!ready}
      title={ready ? `Expand ${name}` : undefined}
      disabled={!ready}
      onClick={(event) => {
        // WebKit does not focus buttons on pointer activation; the viewer
        // returns focus here. Its dialog lives beside the Markdown, not in
        // this paragraph, so the document stays valid and themed.
        event.currentTarget.focus({ preventScroll: true });
        setDialogHost(event.currentTarget.closest(".rich-markdown") ?? event.currentTarget.closest(".app-shell") ?? document.body);
      }}
    >
      {image}
    </button>
    {caption && <span className="md-image-caption">{caption}</span>}
    {ready && dialogHost && createPortal(<ImagePreviewDialog source={url} name={name} open onClose={collapse} triggerRef={triggerRef} />, dialogHost)}
  </span>;
}
