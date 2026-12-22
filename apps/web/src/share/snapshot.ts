// A visual as a still. It's loaded once more, out of sight, in the same sandboxed frame as in the app
// (visuals/frame.ts), and the frame is asked for its page as it looks when it's done: with the user's
// fonts in it. Diagrams and drawings are SVG, so they stay sharp; a chart is a picture of its canvas.
import type { VisualKind } from "@mythra/protocol";
import type { Still } from "../timeline/context.ts";
import { blocksPage, describeBlocked, GUTTER } from "../timeline/visuals/Frame.tsx";
import { renderMermaid } from "../timeline/visuals/mermaid.ts";
import { visualFonts } from "../timeline/visuals/useVisualFonts.ts";
import {
  askForSnapshot,
  buildVisualFrame,
  type FrameFonts,
  type FrameMessage,
  frameTokens,
  loadFrameDocument,
  loadFrameFonts,
  loadFrameLibraries,
  readFrameMessage,
  readFrameSnapshot,
} from "../visuals/index.ts";
import { staticPage, svgPicture } from "./static.ts";

type Mode = "light" | "dark";

/** The conversation's column (--measure): what a visual was laid out for. */
const WIDTH = 720;
/** A page may still draw after it loaded; a chart is there at once. */
const SETTLE_MS = { chart: 80, svg: 80, html: 500 } as const;
const LIMIT_MS = 10_000;
/** Charts are pixels: enough of them for a sharp screen and for print. */
const CHART_SCALE = 2;

let last = 0;

/** A page asked for its picture anyway when it never says how big it is. */
const SILENT_MS = 4_000;

export interface SnapshotOptions {
  fonts: FrameFonts;
  /** Drawn by Mythra (Mermaid's SVG). */
  ours?: boolean;
  /** How wide the page is laid out, and the room around it inside that. */
  width?: number;
  gutter?: number;
  /** How long a page may go on drawing after it loaded. */
  settleMs?: number;
  /** Hears everything the page says. With it, a page that is blank or broken is still a snapshot. */
  onMessage?: (m: FrameMessage) => void;
}

/** Loads a visual once more, out of sight, and returns its page as it looks when it's done. */
export async function snapshotFrame(
  kind: "chart" | "svg" | "html",
  title: string,
  content: string,
  mode: Mode,
  o: SnapshotOptions,
) {
  const { fonts, onMessage: hear, width: column = WIDTH, settleMs = SETTLE_MS[kind] } = o;
  const frameId = `share${++last}`;
  const libs = await loadFrameLibraries(kind, content);
  const attrs = buildVisualFrame({ kind, title, content }, libs, {
    frameId,
    theme: mode,
    fonts,
    tokens: frameTokens(),
    ours: o.ours ?? false,
    gutter: o.gutter ?? 0,
    chartScale: CHART_SCALE,
  });
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", attrs.sandbox);
  frame.setAttribute("referrerpolicy", attrs.referrerPolicy);
  frame.setAttribute("allow", attrs.allow);
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // In the window, because a frame outside it isn't drawn, but not to be seen or touched.
  Object.assign(frame.style, {
    position: "fixed",
    colorScheme: mode,
    zIndex: "-1",
    left: "0",
    top: "0",
    width: `${column}px`,
    height: "600px",
    border: "0",
    opacity: "0",
    pointerEvents: "none",
  });
  let stop = () => {};
  try {
    return await new Promise<{
      html: string;
      height: number;
      width: number;
      scale: number;
      blank: boolean;
      /** It has a background of its own, and so no gutter. */
      filled: boolean;
    }>((resolve, reject) => {
      const limit = setTimeout(() => reject(new Error("It took too long to draw.")), LIMIT_MS);
      let ask: ReturnType<typeof setTimeout> | undefined;
      const askIn = (ms: number) => {
        ask ??= setTimeout(() => askForSnapshot(frame, frameId), ms);
      };
      const silent = setTimeout(() => askIn(0), SILENT_MS);
      let width = column;
      let filled = false;
      const room = () => (filled ? column - 2 * (o.gutter ?? 0) : column);
      const listen = (e: MessageEvent) => {
        const page = readFrameSnapshot(e, frame.contentWindow, frameId);
        if (page?.blank && !hear) return reject(new Error("There's nothing in it to see."));
        if (page) return resolve({ ...page, width, scale: room() / width, filled });
        const m = readFrameMessage(e, frame.contentWindow, frameId);
        if (m) hear?.(m);
        if (m?.type === "filled" && m.on !== filled) {
          const before = room();
          filled = m.on;
          if (width === before) {
            width = room();
            frame.style.width = `${width}px`;
          }
        }
        // Wider than the conversation: laid out at its own width, and scaled in the saved page.
        if (m?.type === "size" && m.width && m.width > width) {
          width = m.width;
          frame.style.width = `${width}px`;
        }
        if (m?.type === "size") askIn(settleMs);
        else if (hear) return;
        else if (m?.type === "error" && kind === "chart") reject(new Error(m.message));
        else if (m?.type === "blocked" && blocksPage(m)) {
          const { what, host } = describeBlocked(m);
          reject(new Error(`It tried to load ${what} from ${host}.`));
        }
      };
      window.addEventListener("message", listen);
      stop = () => {
        window.removeEventListener("message", listen);
        clearTimeout(limit);
        clearTimeout(ask);
        clearTimeout(silent);
      };
      loadFrameDocument(frame, attrs.doc);
      document.body.append(frame);
    });
  } finally {
    stop();
    frame.remove();
  }
}

function pictureIn(html: string) {
  const img = new DOMParser().parseFromString(html, "text/html").querySelector("img");
  const src = img?.getAttribute("src") ?? "";
  if (!img || !src.startsWith("data:image/png")) throw new Error("It couldn't be drawn.");
  return {
    src,
    width: Number(img.getAttribute("width")) || undefined,
    height: Number(img.getAttribute("height")) || undefined,
  };
}

/** The still for one visual. Never throws: a visual that can't be drawn says why in its place. */
export async function still(
  kind: VisualKind | string,
  title: string,
  content: string,
  mode: Mode,
): Promise<Still> {
  try {
    const { chat, code } = visualFonts();
    const fonts = await loadFrameFonts(chat, code);
    if (kind === "mermaid" || kind === "svg") {
      const drawing = kind === "svg" ? content : await renderMermaid(content, mode, fonts);
      const { html } = await snapshotFrame("svg", title, drawing, mode, {
        fonts,
        ours: kind === "mermaid",
      });
      const svg = svgPicture(html, fonts.text);
      if (!svg) throw new Error("There's no drawing in it.");
      return { ...svg, mode };
    }
    if (kind === "chart") {
      const { html } = await snapshotFrame(kind, title, content, mode, { fonts });
      return { ...pictureIn(html), mode };
    }
    if (kind === "html") {
      const { html, height, scale, filled } = await snapshotFrame(kind, title, content, mode, {
        fonts,
        width: WIDTH + 2 * GUTTER,
        gutter: GUTTER,
      });
      const tall = Math.max(40, Math.ceil(height * scale));
      return { doc: staticPage(html, mode, scale), height: tall, filled, mode };
    }
    throw new Error("This kind of visual needs a newer Mythra Code.");
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
