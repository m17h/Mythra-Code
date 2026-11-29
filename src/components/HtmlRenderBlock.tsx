import { createContext, isValidElement, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { Check, Clipboard, Code2, ExternalLink, Eye, Maximize2, Play, RotateCw, X } from "lucide-react";
import type { Element } from "hast";
import { PixelWorkingMark } from "./PixelWorkingMark";
import { useTimelineEnvironment, type TimelineEnvironment } from "./TimelineEnvironment";
import "./HtmlRenderBlock.css";

/**
 * Live views for ```html-render fenced blocks in assistant replies.
 *
 * A finished block's document is registered with the native side and framed
 * from the `mythra-view` scheme in an `<iframe sandbox="allow-scripts">`
 * (opaque origin, no same-origin access, popups, forms or top navigation).
 * The served page carries its own strict CSP and a small bootstrap
 * (src-tauri/src/html_view.rs) that reports its height, forwards link clicks
 * here as open requests and applies the app theme as `--mythra-*` variables.
 *
 * Everything the frame posts is untrusted: only messages whose source is one
 * of this block's frames are read and heights are clamped. A view's script
 * can send an open request at any time, so a link never opens by itself: it
 * is shown in a bar outside the frame, which the person must click.
 */

/** The Markdown source of the block being rendered. Set only for assistant
 * replies, so user text and reasoning keep ```html-render as plain code. */
export const HtmlRenderSource = createContext<string | null>(null);
/** True while the reply around the block is still arriving. */
export const HtmlRenderStreaming = createContext(false);

export const LOCAL_HTML_VIEWS: NonNullable<TimelineEnvironment["htmlViews"]> = {
  register: async (html) => {
    if (!isTauri()) throw new Error("Live views need the Mythra Code app.");
    const id = await invoke<string>("html_view_register", { html });
    return convertFileSrc(id, "mythra-view");
  },
};

const FENCE_LANGUAGE = /(?:^|\s)language-html-render(?:\s|$)/;
const OPEN_FENCE = /^[ \t>]*(`{3,}|~{3,})/;
const CLOSE_FENCE = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/;

function codeText(children: ReactNode): string {
  if (typeof children === "string") return children;
  if (Array.isArray(children)) return children.map((child) => typeof child === "string" ? child : "").join("");
  return "";
}

/** Whether the fence that produced `node` has its closing line in `source`. */
function fenceClosed(source: string, node: Element | undefined): boolean {
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  if (typeof start !== "number" || typeof end !== "number") return false;
  const lines = source.slice(start, end).split("\n");
  if (lines.length < 2) return false;
  const open = OPEN_FENCE.exec(lines[0]!);
  const close = CLOSE_FENCE.exec(lines[lines.length - 1]!);
  return Boolean(open && close && close[1]![0] === open[1]![0] && close[1]!.length >= open[1]!.length);
}

/**
 * For a Markdown `pre` in an assistant reply: the ```html-render code it
 * holds, and whether it is finished (its fence closed, or the reply ended).
 * Null for every other block.
 */
export function useHtmlRenderFence(children: ReactNode, node: Element | undefined): { code: string; complete: boolean } | null {
  const source = useContext(HtmlRenderSource);
  const streaming = useContext(HtmlRenderStreaming);
  if (source === null) return null;
  const child = Array.isArray(children) ? children.find(isValidElement) : children;
  if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) return null;
  if (!FENCE_LANGUAGE.test(child.props.className ?? "")) return null;
  return { code: codeText(child.props.children), complete: !streaming || fenceClosed(source, node) };
}

interface ViewTheme {
  scheme: "light" | "dark";
  bg: string; surface: string; fg: string; muted: string; accent: string; line: string;
  danger: string; warning: string; success: string;
  "font-sans": string; "font-mono": string;
}

const THEME_SOURCES: ReadonlyArray<[Exclude<keyof ViewTheme, "scheme">, string]> = [
  ["bg", "--bg"], ["surface", "--panel"], ["fg", "--text"], ["muted", "--muted"], ["accent", "--accent"],
  ["line", "--line-strong"], ["danger", "--red"], ["warning", "--orange"], ["success", "--green"],
  ["font-sans", "--font-sans"], ["font-mono", "--font-mono"],
];

function readTheme(element: HTMLElement | null): ViewTheme {
  const style = element ? getComputedStyle(element) : null;
  const theme = { scheme: element?.closest("[data-color-scheme]")?.getAttribute("data-color-scheme") === "light" ? "light" : "dark" } as ViewTheme;
  for (const [key, property] of THEME_SOURCES) theme[key] = style?.getPropertyValue(property).trim() ?? "";
  return theme;
}

/** The app theme as the frame's variables, following theme changes. */
function useViewTheme(element: HTMLElement | null): ViewTheme {
  const [theme, setTheme] = useState(() => readTheme(element));
  useEffect(() => {
    if (!element) return;
    let frame = 0;
    let last = "";
    const update = () => {
      frame = 0;
      const next = readTheme(element);
      const key = JSON.stringify(next);
      if (key !== last) { last = key; setTheme(next); }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    const observer = new MutationObserver(schedule);
    const attributeFilter = ["class", "style", "data-theme", "data-color-scheme", "data-custom-theme"];
    const shell = element.closest(".app-shell");
    if (shell) observer.observe(shell, { attributes: true, attributeFilter });
    observer.observe(document.documentElement, { attributes: true, attributeFilter });
    // Custom themes arrive as stylesheets.
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, [element]);
  return theme;
}

const INITIAL_HEIGHT = 160;
const MIN_HEIGHT = 32;
/** Taller views scroll inside their frame. */
const MAX_INLINE_HEIGHT = 640;
/** A link bar ignores clicks this soon after it appears, so a view can't
 * slip a link under a click that was already on its way. */
const LINK_ARM_MS = 500;

const LINK_SHOWN_PATH_CHARS = 120;

type ViewLink = { url: string; origin: string; rest: string; at: number };

/** An http(s) link a view asked to open, split so its site is always shown
 * in full; null for anything else, including addresses with a user name that
 * could disguise the real host. */
function viewLink(raw: string): ViewLink | null {
  if (raw.length > 4096) return null;
  try {
    const url = new URL(raw);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
    const rest = url.href.slice(url.origin.length);
    return { url: url.href, origin: url.origin, rest: rest.length > LINK_SHOWN_PATH_CHARS ? `${rest.slice(0, LINK_SHOWN_PATH_CHARS)}…` : rest, at: performance.now() };
  } catch {
    return null;
  }
}

function titleFromDocument(code: string): string | null {
  const match = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(code);
  const title = match?.[1]?.replace(/\s+/g, " ").trim();
  return title || null;
}

/**
 * Views that arrived live or were run in this session. A view from a saved
 * thread waits for Run, so one whose script never ends can't hang the app
 * every time the thread is reopened. Kept by document, so a live view that
 * is remounted (scrolling, switching threads) keeps running.
 */
const ranViews = new Set<string>();

function postToFrame(frame: HTMLIFrameElement | null, message: object) {
  frame?.contentWindow?.postMessage({ mythraView: 1, ...message }, "*");
}

export function HtmlRenderBlock({ code, complete, source }: { code: string; complete: boolean; source: ReactNode }) {
  const environment = useTimelineEnvironment();
  const host = environment.htmlViews;
  const streaming = useContext(HtmlRenderStreaming);
  // Seen while its reply was arriving, or already run: runs by itself.
  const [armed, setArmed] = useState(() => !complete || streaming || ranViews.has(code));
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const theme = useViewTheme(element);
  const [showSource, setShowSource] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [height, setHeight] = useState(INITIAL_HEIGHT);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const dialogFrameRef = useRef<HTMLIFrameElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const environmentRef = useRef(environment);
  environmentRef.current = environment;
  // The frame that asked: its link is only ever shown while that frame is.
  const [link, setLink] = useState<(ViewLink & { frame: HTMLIFrameElement }) | null>(null);
  const label = useMemo(() => titleFromDocument(code) ?? "HTML view", [code]);
  const live = complete && Boolean(host) && armed;
  // Source and view are a choice only where a view can exist.
  const canToggle = !complete || (Boolean(host) && !failure);

  useEffect(() => {
    if (!complete || !host || !armed) return;
    ranViews.add(code);
    let current = true;
    setFailure(null);
    host.register(code).then(
      (next) => { if (current) setUrl(next); },
      (reason: unknown) => {
        if (!current) return;
        setUrl(null);
        setFailure(reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "The view could not be loaded.");
      },
    );
    return () => { current = false; };
  }, [code, complete, host, armed, reloads]);

  // The first theme travels in the URL fragment so the view never flashes
  // another scheme; later changes are posted. Changing it never reloads.
  const frameSource = useMemo(() => url ? `${url}#${encodeURIComponent(JSON.stringify(themeRef.current))}` : null, [url, reloads]);
  // A replaced or reloaded frame's pending link is not its own, and a frame
  // that left (source view, closed dialog) takes its link with it.
  useEffect(() => setLink(null), [frameSource]);
  useEffect(() => { setLink((current) => current && !current.frame.isConnected ? null : current); });

  useEffect(() => {
    postToFrame(frameRef.current, { type: "theme", theme });
    postToFrame(dialogFrameRef.current, { type: "theme", theme });
  }, [theme]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const inline = frameRef.current;
      const dialog = dialogFrameRef.current;
      const frame = inline && event.source === inline.contentWindow ? inline : dialog && event.source === dialog.contentWindow ? dialog : null;
      const data: unknown = event.data;
      if (!frame || !data || typeof data !== "object" || (data as { mythraView?: unknown }).mythraView !== 1) return;
      const message = data as { type?: unknown; height?: unknown; url?: unknown };
      if (message.type === "ready") postToFrame(frame, { type: "theme", theme: themeRef.current });
      else if (message.type === "size" && frame === inline && typeof message.height === "number" && Number.isFinite(message.height)) {
        setHeight(Math.min(MAX_INLINE_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(message.height))));
      } else if (message.type === "open" && typeof message.url === "string") {
        const target = viewLink(message.url);
        const { openExternalUrl, canOpenLink } = environmentRef.current;
        if (!target || !openExternalUrl || canOpenLink?.(target.url) === false) return;
        // The shown destination is frozen until it is opened or dismissed,
        // so a view can't swap it while the person is pressing Open.
        setLink((current) => current?.frame.isConnected ? current : { ...target, frame });
      } else if (message.type === "escape" && frame === dialog) setExpanded(false);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    // The top layer escapes transcript clipping and the reveal mask.
    if (expanded && typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
    return () => {
      if (!dialog.open) return;
      dialog.close();
      expandRef.current?.focus({ preventScroll: true });
    };
  }, [expanded]);

  const copy = useCallback(() => {
    navigator.clipboard.writeText(code.replace(/\n$/, "")).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    }).catch(() => {});
  }, [code]);

  const reload = () => { setHeight(INITIAL_HEIGHT); setUrl(null); setLink(null); setReloads((count) => count + 1); };

  const linkBar = link && <div className="html-render-link" role="status">
    <span className="html-render-link-copy" title={link.url}>This view links to <span className="html-render-link-url"><strong>{link.origin}</strong>{link.rest}</span></span>
    <button type="button" className="html-render-link-open" onClick={() => {
      if (performance.now() - link.at < LINK_ARM_MS) return;
      setLink(null);
      void environmentRef.current.openExternalUrl?.(link.url);
    }}><ExternalLink size={12} aria-hidden="true" />Open</button>
    <button type="button" className="html-render-link-dismiss" aria-label="Dismiss link" title="Dismiss" onClick={() => setLink(null)}><X size={13} aria-hidden="true" /></button>
  </div>;

  let body: ReactNode;
  if (showSource && canToggle) body = source;
  else if (!complete) body = <div className="html-render-status" role="status"><PixelWorkingMark />Building view…</div>;
  else if (!host) body = <><p className="html-render-note">Live views open only in chats on this device. Showing the source.</p>{source}</>;
  else if (!armed) body = <div className="html-render-status html-render-idle">
    <span>This view runs its own scripts.</span>
    <button type="button" className="html-render-run" onClick={() => setArmed(true)}><Play size={12} aria-hidden="true" />Run view</button>
  </div>;
  else if (failure) body = <><p className="html-render-note" role="alert">{failure} Showing the source.</p>{source}</>;
  else if (!frameSource) body = <div className="html-render-status" role="status"><PixelWorkingMark />Loading view…</div>;
  else body = <iframe
    key={reloads}
    ref={frameRef}
    className="html-render-frame"
    src={frameSource}
    sandbox="allow-scripts"
    referrerPolicy="no-referrer"
    title={label}
    style={{ height, colorScheme: theme.scheme }}
  />;

  return <div className="html-render" ref={setElement} data-state={!complete ? "building" : showSource ? "source" : "view"}>
    <div className="html-render-header">
      <span className="html-render-label" title={label}>{label}</span>
      <span className="html-render-actions">
        {canToggle && <button type="button" aria-pressed={showSource} aria-label={showSource ? "Show view" : "Show source"} title={showSource ? "Show view" : "Show source"} onClick={() => setShowSource((value) => !value)}>
          {showSource ? <Eye size={13} aria-hidden="true" /> : <Code2 size={13} aria-hidden="true" />}
        </button>}
        <button type="button" aria-label={copied ? "Source copied" : "Copy source"} title={copied ? "Copied" : "Copy source"} onClick={copy}>
          {copied ? <Check size={13} aria-hidden="true" /> : <Clipboard size={13} aria-hidden="true" />}
        </button>
        {live && <button type="button" aria-label="Reload view" title="Reload view" onClick={reload}><RotateCw size={13} aria-hidden="true" /></button>}
        {live && frameSource && <button type="button" ref={expandRef} aria-label="Expand view" aria-haspopup="dialog" title="Expand view" onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setExpanded(true);
        }}><Maximize2 size={13} aria-hidden="true" /></button>}
      </span>
    </div>
    {live && !expanded && linkBar}
    <div className="html-render-body">{body}</div>
    {expanded && frameSource && <dialog
      ref={dialogRef}
      className="html-render-dialog"
      aria-label={`Expanded view: ${label}`}
      onClose={(event) => {
        if (event.currentTarget.open) return;
        setExpanded(false);
        expandRef.current?.focus({ preventScroll: true });
      }}
      onCancel={(event) => { event.preventDefault(); setExpanded(false); }}
      onKeyDown={(event) => {
        // App shortcuts include Escape to stop a running turn; the view owns keys while open.
        event.stopPropagation();
        if (event.key === "Escape") { event.preventDefault(); setExpanded(false); }
      }}
    >
      <div className="html-render-dialog-header">
        <span title={label}>{label}</span>
        <button type="button" aria-label="Close expanded view" autoFocus onClick={() => setExpanded(false)}><X size={18} aria-hidden="true" /></button>
      </div>
      {linkBar}
      <iframe
        ref={dialogFrameRef}
        className="html-render-dialog-frame"
        src={frameSource}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        title={label}
        style={{ colorScheme: theme.scheme }}
      />
    </dialog>}
  </div>;
}
