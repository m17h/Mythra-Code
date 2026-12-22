// The sandboxed <iframe> behind every chart, diagram, SVG and page, inline and full size. The
// document comes from `buildVisualFrame` (sandbox="allow-scripts", never allow-same-origin, CSP
// first); Mermaid goes through the shared renderer and shows as SVG. In the desktop app the frame
// loads the shell's frame origin and is handed the document by postMessage; in a browser it gets
// the document as srcdoc (visuals/host.ts). The frame reports its own height, script errors and
// anything the CSP blocked by postMessage, checked by `readFrameMessage`.
import type { VisualKind } from "@mythra/protocol";
import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import {
  buildVisualFrame,
  type FrameAttributes,
  type FrameFonts,
  type FrameLibraries,
  type FrameMessage,
  frameHostUrl,
  frameOrigin,
  frameTokens,
  loadFrameFonts,
  loadFrameLibraries,
  readFrameMessage,
  sendFrameDocument,
  setFrameTheme,
} from "../../visuals/index.ts";
import { useTimelineEnv } from "../context.ts";
import { renderMermaid } from "./mermaid.ts";
import { useColorMode } from "./useColorMode.ts";
import { useFrameTokens } from "./useFrameTokens.ts";
import { useVisualFonts } from "./useVisualFonts.ts";

export type Built = { attrs: FrameAttributes } | { error: string } | null;

/** A frame id unique to this component, safe inside the frame's script. */
export function useFrameId(): string {
  return `v${useId().replace(/[^\w-]/g, "")}`;
}

/** Everything follows the mode where it is but a Mermaid diagram, which is drawn again. */
const followsMode = (kind: string) => kind !== "mermaid";

/** Room around a visual in its frame, for focus rings and shadows: visuals.module.css takes it back
 * outside, so what's in the frame lines up with the reply. */
export const GUTTER = 8;

/**
 * Builds the frame for this content, look and fonts, and again when one of them changes; null while
 * a font, a library or the diagram loads. A change of mode only rebuilds a diagram: the rest keep what
 * you did in them (`Frame` tells them).
 */
export function useFrame(
  kind: VisualKind | string,
  content: string | null,
  frameId: string,
  title: string,
  chartHeight?: number,
  gutter = GUTTER,
): Built {
  const theme = useColorMode();
  const { chat, code } = useVisualFonts();
  const [state, setState] = useState<{ key: string; built: Built }>({ key: "", built: null });
  const tokens = useFrameTokens();
  const drawnFor = followsMode(kind) ? "" : theme;
  const latest = useRef(theme);
  latest.current = theme;
  const key = `${kind}\n${drawnFor}\n${tokens}\n${chat}\n${code}\n${chartHeight ?? ""}\n${gutter}\n${content ?? ""}`;
  useEffect(() => {
    if (content === null) return;
    let live = true;
    const done = (built: Built) => live && setState({ key, built });
    const mode = drawnFor || latest.current;
    const build = (k: VisualKind, c: string, libs: FrameLibraries, fonts: FrameFonts) => {
      const ours = kind === "mermaid";
      const size = chartHeight ? { chartHeight } : {};
      const options = { frameId, theme: mode, fonts, tokens, ours, gutter, ...size };
      done({ attrs: buildVisualFrame({ kind: k, title, content: c }, libs, options) });
    };
    const draw = async () => {
      if (kind === "mermaid") {
        const fonts = await loadFrameFonts(chat, code);
        build("svg", await renderMermaid(content, mode, fonts), {}, fonts);
      } else if (kind === "html" || kind === "svg" || kind === "chart") {
        const [fonts, libs] = await Promise.all([
          loadFrameFonts(chat, code),
          loadFrameLibraries(kind, content),
        ]);
        build(kind, content, libs, fonts);
      } else throw new Error("This kind of visual needs a newer Mythra Code.");
    };
    draw().catch((err: unknown) =>
      done({ error: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      live = false;
    };
  }, [key, kind, content, drawnFor, tokens, chat, code, frameId, title, chartHeight, gutter]);
  return state.key === key ? state.built : null;
}

export function Frame({
  attrs,
  frameId,
  mode,
  interactive = false,
  className,
  style,
  onMessage,
}: {
  attrs: FrameAttributes;
  frameId: string;
  /** The mode the page asked for, when it isn't the app's. */
  mode?: "light" | "dark" | undefined;
  /** It's there to be used, so Tab reaches it. */
  interactive?: boolean;
  className?: string | undefined;
  style?: CSSProperties | undefined;
  onMessage: (m: FrameMessage) => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const env = useTimelineEnv();
  const handler = useRef(onMessage);
  handler.current = (m) => {
    if (m.type !== "link") onMessage(m);
    else if (ref.current) env.askLink?.(frameId, m.url, ref.current);
  };
  useEffect(() => {
    const listen = (e: MessageEvent) => {
      const m = readFrameMessage(e, ref.current?.contentWindow, frameId);
      if (m) handler.current(m);
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [frameId]);
  const theme = useColorMode();
  useEffect(() => {
    if (ref.current) setFrameTheme(ref.current, frameId, theme);
  }, [frameId, theme]);
  // It may have loaded after the mode changed (frames off screen wait).
  const loaded = (frame: HTMLIFrameElement) => setFrameTheme(frame, frameId, theme);
  // The page's `prefers-color-scheme` follows its frame's color-scheme.
  const shared = {
    ref,
    className,
    style: { ...style, colorScheme: mode ?? theme },
    // Unless it has controls, it's a picture here, and Tab passes it by.
    tabIndex: interactive ? 0 : -1,
  };
  const { doc, ...frameAttrs } = attrs;
  const origin = frameOrigin();
  if (!origin) {
    return (
      <iframe {...shared} {...frameAttrs} srcDoc={doc} onLoad={(e) => loaded(e.currentTarget)} />
    );
  }
  return (
    <iframe
      // The host page takes one document, so a new one (theme, size, content) gets a new frame.
      key={generation(attrs)}
      {...shared}
      {...frameAttrs}
      src={frameHostUrl(origin)}
      onLoad={(e) => {
        if (!sendFrameDocument(e.currentTarget, doc)) loaded(e.currentTarget);
      }}
    />
  );
}

const generations = new WeakMap<FrameAttributes, number>();
let lastGeneration = 0;
/** A number per built document, for the frame's key. */
function generation(attrs: FrameAttributes): number {
  let n = generations.get(attrs);
  if (n === undefined) {
    n = ++lastGeneration;
    generations.set(attrs, n);
  }
  return n;
}

/** What the CSP refused, said plainly: "a script from cdn.jsdelivr.net". */
export function describeBlocked(b: { url: string; directive: string }): {
  what: string;
  host: string;
} {
  let host = b.url;
  try {
    host = new URL(b.url).host || b.url;
  } catch {
    // Not a URL ("eval", "inline"): say it as it came.
  }
  const d = b.directive;
  const what = d.startsWith("script")
    ? "a script"
    : d.startsWith("style")
      ? "a stylesheet"
      : d.startsWith("img")
        ? "an image"
        : d.startsWith("font")
          ? "a font"
          : d.startsWith("connect")
            ? "data"
            : "something";
  return { what, host };
}

/** Fonts from Google: every page asks, and every page gets the user's own instead. Nothing's missing. */
export const harmless = (b: { url: string }) =>
  /^https?:\/\/fonts\.(googleapis|gstatic)\.com\b/i.test(b.url);

/** A blocked script means the page didn't run; a blocked font or image only looks a bit off. */
export const blocksPage = (b: { url: string; directive: string }) =>
  b.directive.startsWith("script") && /^(https?|wss?):/i.test(b.url);
