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
  loadFrameFonts,
  loadFrameLibraries,
  readFrameMessage,
  sendFrameDocument,
} from "../../visuals/index.ts";
import { renderMermaid } from "./mermaid.ts";
import { useColorMode } from "./useColorMode.ts";
import { useVisualFonts } from "./useVisualFonts.ts";

export type Built = { attrs: FrameAttributes } | { error: string } | null;

/** A frame id unique to this component, safe inside the frame's script. */
export function useFrameId(): string {
  return `v${useId().replace(/[^\w-]/g, "")}`;
}

/**
 * Builds the frame for this content, theme and fonts, and again when one of them changes; null while
 * a font, a library or the diagram loads.
 */
export function useFrame(
  kind: VisualKind | string,
  content: string | null,
  frameId: string,
  title: string,
  chartHeight?: number,
): Built {
  const theme = useColorMode();
  const { chat, code } = useVisualFonts();
  const [state, setState] = useState<{ key: string; built: Built }>({ key: "", built: null });
  const key = `${kind}\n${theme}\n${chat}\n${code}\n${chartHeight ?? ""}\n${content ?? ""}`;
  useEffect(() => {
    if (content === null) return;
    let live = true;
    const done = (built: Built) => live && setState({ key, built });
    const build = (k: VisualKind, c: string, libs: FrameLibraries, fonts: FrameFonts) => {
      const options = { frameId, theme, fonts, ...(chartHeight ? { chartHeight } : {}) };
      done({ attrs: buildVisualFrame({ kind: k, title, content: c }, libs, options) });
    };
    const draw = async () => {
      if (kind === "mermaid") {
        const fonts = await loadFrameFonts(chat, code);
        build("svg", await renderMermaid(content, theme, fonts), {}, fonts);
      } else if (kind === "html" || kind === "svg" || kind === "chart") {
        const [fonts, libs] = await Promise.all([
          loadFrameFonts(chat, code),
          loadFrameLibraries(kind),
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
  }, [key, kind, content, theme, chat, code, frameId, title, chartHeight]);
  return state.key === key ? state.built : null;
}

export function Frame({
  attrs,
  frameId,
  className,
  style,
  onMessage,
}: {
  attrs: FrameAttributes;
  frameId: string;
  className?: string | undefined;
  style?: CSSProperties | undefined;
  onMessage: (m: FrameMessage) => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const handler = useRef(onMessage);
  handler.current = onMessage;
  useEffect(() => {
    const listen = (e: MessageEvent) => {
      const m = readFrameMessage(e, ref.current?.contentWindow, frameId);
      if (m) handler.current(m);
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [frameId]);
  const { doc, ...frameAttrs } = attrs;
  const origin = frameOrigin();
  // Not tabbable: the frame is a picture here; full size is where you use it.
  if (!origin) {
    return (
      <iframe
        ref={ref}
        className={className}
        style={style}
        tabIndex={-1}
        {...frameAttrs}
        srcDoc={doc}
      />
    );
  }
  return (
    <iframe
      // The host page takes one document, so a new one (theme, size, content) gets a new frame.
      key={generation(attrs)}
      ref={ref}
      className={className}
      style={style}
      tabIndex={-1}
      {...frameAttrs}
      src={frameHostUrl(origin)}
      onLoad={(e) => sendFrameDocument(e.currentTarget, doc)}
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

/** A blocked script means the page didn't run; a blocked font or image only looks a bit off. */
export const blocksPage = (b: { url: string; directive: string }) =>
  b.directive.startsWith("script") && /^(https?|wss?):/i.test(b.url);
