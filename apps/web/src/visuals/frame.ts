// The sandboxed frame every agent visual renders in (decisions/0007, protocol.md §5.5a). It turns a
// visual into the document and attributes of an <iframe>, and knows nothing about styling. How the
// document gets into the frame (the shell's frame origin, or srcdoc in a browser) is host.ts's.
//
// Safety, in layers:
// - `sandbox="allow-scripts"` and never `allow-same-origin`: the frame gets an opaque origin, so its
//   scripts can't reach the app's DOM, storage, cookies, the engine connection or its ticket. No
//   forms, popups, top navigation, downloads or modals either.
// - The CSP below, `default-src 'none'`: inline script and style only, images and fonts only from
//   data: and blob:, and no fetch, XHR, WebSocket, frames, workers, forms or base URL. In the app the
//   frame origin's response sends it as a header (frame_host.rs, byte for byte); the document also
//   opens with it as a meta tag, the only policy a srcdoc frame in a browser gets.
// - Fonts come in as data: URLs inside the document (fonts.ts), so the frame needs no way to load one.
// - Mermaid and Chart.js run inside the frame from the pinned copies in this build (libraries.ts),
//   inlined into the document; nothing is ever loaded from a CDN.
// - A link never navigates: it asks the app, which asks the user (links.ts). Pictures from the project are
//   already in the page as data: URLs when it gets here (core/visuals/page-images.ts).
// The page hosting the frame must also keep its own `frame-src` to the frame origin, because a
// frame may still try to navigate itself; that navigation is checked against the page's policy.
import { ChartSpec, type VisualKind } from "@mythra/protocol";
import { pageStyle } from "./base.ts";
import { chartConfig } from "./chart.ts";
import { type FrameFonts, fontScript, fontStyle, MERMAID_CONFIG, scriptJson } from "./fonts.ts";
import { LINK_MAX } from "./links.ts";
import { CHART_TAG, wantsChart, withChart } from "./page-chart.ts";
import { prelude } from "./prelude.ts";

/** The only sandbox tokens a visual frame ever gets. */
export const FRAME_SANDBOX = "allow-scripts";

export const FRAME_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "manifest-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

export interface FrameLibraries {
  /** The pinned mermaid.min.js source (needed for `mermaid`). */
  mermaid?: string;
  /** The pinned Chart.js UMD source (needed for `chart`, and for a page that asks for it). */
  chart?: string;
}

export interface FrameOptions {
  /** Ties the frame's messages to this frame (`readFrameMessage`). */
  frameId: string;
  theme: "light" | "dark";
  /** The user's Chat and Code fonts, embedded (`loadFrameFonts`). */
  fonts: FrameFonts;
  /** Mythra's tokens as CSS declarations, for a page to use (`frameTokens`). */
  tokens?: string;
  /** Drawn by Mythra (Mermaid's SVG), so there's nothing about it to mend. */
  ours?: boolean;
  /** Room around the page in CSS pixels, for focus rings and shadows; none once it has a background. */
  gutter?: number;
  /** Height in CSS pixels for a chart's drawing area (default 320). */
  chartHeight?: number;
  /** How many pixels a chart draws per CSS pixel; the screen's own when unset. */
  chartScale?: number;
}

/** A frame's document plus the attributes for its <iframe>. `title` is the accessible name. */
export interface FrameAttributes {
  /** The whole document, CSP first. Frame.tsx hands it to the frame host or sets it as srcdoc. */
  doc: string;
  sandbox: typeof FRAME_SANDBOX;
  title: string;
  referrerPolicy: "no-referrer";
  allow: "";
  loading: "lazy";
}

export interface VisualSource {
  kind: VisualKind;
  title: string;
  content: string;
}

/**
 * A pinned library inlined as a classic script. It must not contain `<script` or `</script` (that
 * would end or confuse the element); the pinned builds don't, and a test holds them to it.
 */
function inlineLibrary(name: string, source: string | undefined): string {
  if (!source) throw new Error(`The ${name} library wasn't loaded for this frame.`);
  if (/<\/?script/i.test(source)) throw new Error(`The ${name} library can't be inlined safely.`);
  return `<script>${source}</script>`;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);

function body(v: VisualSource, libs: FrameLibraries, o: FrameOptions): string {
  switch (v.kind) {
    case "html":
      return wantsChart(v.content)
        ? withChart(v.content, inlineLibrary("Chart.js", libs.chart), {
            font: o.fonts.text,
            scale: o.chartScale,
          })
        : v.content;
    case "svg":
      return `<div class="mythra-svg">${v.content}</div>`;
    case "mermaid":
      return `<div id="mythra-mermaid"></div>${inlineLibrary("Mermaid", libs.mermaid)}
<script>(async()=>{try{await __mythraFonts();mermaid.initialize((${MERMAID_CONFIG})(${scriptJson(o.theme)},${scriptJson(o.fonts.text)},${scriptJson(o.fonts.code)}));
const r=await mermaid.render("mythra-diagram",${scriptJson(v.content)});
document.getElementById("mythra-mermaid").innerHTML=r.svg;}catch(e){__mythraFail(e&&e.message||e);}})();</script>`;
    case "chart": {
      let spec: ChartSpec;
      try {
        spec = ChartSpec.parse(JSON.parse(v.content));
      } catch {
        return `<pre class="mythra-error">This chart's data couldn't be read.</pre>`;
      }
      const height = o.chartHeight ?? 320;
      return `<div style="position:relative;height:${height}px"><canvas id="mythra-chart"></canvas></div>
${withChart(CHART_TAG, inlineLibrary("Chart.js", libs.chart), { font: o.fonts.text, scale: o.chartScale })}
<script>try{const cfg=${scriptJson(chartConfig(spec))},unit=${scriptJson(spec.unit?.trim() ?? "")};
if(unit){const fmt=(v)=>v+" "+unit;cfg.options.plugins.tooltip={callbacks:{label:(c)=>(c.dataset.label?c.dataset.label+": ":"")+c.formattedValue+" "+unit}};
const axis=cfg.options.indexAxis==="y"?"x":"y";if(cfg.options.scales&&cfg.options.scales[axis])Object.assign(cfg.options.scales[axis].ticks,{callback:fmt});}
new Chart(document.getElementById("mythra-chart"),cfg);}catch(e){__mythraFail(e&&e.message||e);}</script>`;
    }
  }
}

const baseStyle = (fonts: FrameFonts, gutter: number) => `html,body{margin:0;padding:0}
html{forced-color-adjust:none;border:0 solid transparent;border-width:${gutter}px!important}
body{font-family:${fonts.text};overflow-wrap:anywhere}
button,input,select,textarea{font-family:inherit}
code,kbd,samp,pre,tt{font-family:${fonts.code}}
.mythra-svg svg,#mythra-mermaid svg{display:block;max-width:100%;height:auto}
.mythra-error{margin:8px;white-space:pre-wrap;font-size:12px}`;

/** The document and attributes for one visual. Throws only when a needed library is missing. */
export function buildVisualFrame(
  v: VisualSource,
  libs: FrameLibraries,
  o: FrameOptions,
): FrameAttributes {
  const scheme = o.theme === "dark" ? "dark" : "light";
  const page = (v.kind === "html" || v.kind === "svg") && !o.ours;
  const doc = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(FRAME_CSP)}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="${scheme}">
<title>${escapeHtml(v.title)}</title>
${fontStyle(o.fonts)}
<style>${baseStyle(o.fonts, o.gutter ?? 0)}</style>
${o.ours ? `<style id="mythra-base">@layer mythra{body{font-size:14px;line-height:1.45}}</style>` : pageStyle(o.tokens ?? "", o.fonts.code)}
${prelude(o.frameId, scheme, page)}
${fontScript(o.fonts)}
</head><body>
${body(v, libs, o)}
</body></html>`;
  return {
    doc,
    sandbox: FRAME_SANDBOX,
    title: v.title,
    referrerPolicy: "no-referrer",
    allow: "",
    loading: "lazy",
  };
}

export type FrameMessage =
  /** `width` is the content's, only when it's wider than the frame. */
  | { type: "size"; height: number; width?: number }
  | { type: "error"; message: string }
  /** `console.error` or `console.warn`: for an agent checking its page (page-check/). */
  | { type: "console"; message: string }
  /** The page has loaded and there's nothing to see. */
  | { type: "empty" }
  /** It has controls, or listens to the pointer or keys: it's to be used, not only looked at. */
  | { type: "interactive" }
  /** It has a background of its own, so it's a box and not part of the reply. */
  | { type: "filled"; on: boolean }
  /** The pointer came over the page, or left it. */
  | { type: "pointer"; on: boolean }
  /** It has something that reads like an approval or a password prompt, which only Mythra's own are. */
  | { type: "asks" }
  /** It can only be read in this mode, whatever the app's. */
  | { type: "mode"; mode: "light" | "dark" }
  /** The page wants a link opened. Nothing has happened yet, and nothing in it is trusted (links.ts). */
  | { type: "link"; url: string }
  /** The CSP refused something: `url` is what the page asked for, `directive` the rule it hit. */
  | { type: "blocked"; url: string; directive: string };

type FrameEvent = { source: unknown; origin: string; data: unknown };

/** What a frame posted, when it really is from that frame. */
function fromFrame(e: FrameEvent, frameWindow: unknown, frameId: string) {
  if (!frameWindow || e.source !== frameWindow || e.origin !== "null") return null;
  const d = e.data as Record<string, unknown> | null;
  return d && typeof d === "object" && d.mythraFrame === frameId ? d : null;
}

const MAX_HEIGHT = 20_000;
/** Wider content is cut here: scaled down further, nothing in it could be read. */
const MAX_WIDTH = 1_600;

/**
 * A message from a visual frame, or null. Only messages whose source is that frame's window, with
 * the opaque origin a sandboxed frame has and the frame's own id, are accepted.
 */
export function readFrameMessage(
  e: FrameEvent,
  frameWindow: unknown,
  frameId: string,
): FrameMessage | null {
  const d = fromFrame(e, frameWindow, frameId);
  if (!d) return null;
  if (d.type === "size" && typeof d.height === "number" && Number.isFinite(d.height)) {
    const height = Math.max(0, Math.min(d.height, MAX_HEIGHT));
    const wide = typeof d.width === "number" && d.width > 0;
    return {
      type: "size",
      height,
      ...(wide ? { width: Math.min(Number(d.width), MAX_WIDTH) } : {}),
    };
  }
  if ((d.type === "error" || d.type === "console") && typeof d.message === "string") {
    return { type: d.type, message: d.message.slice(0, 2_000) };
  }
  if (d.type === "empty" || d.type === "interactive" || d.type === "asks") return { type: d.type };
  if (d.type === "filled" || d.type === "pointer") return { type: d.type, on: d.on === true };
  if (d.type === "mode" && (d.mode === "light" || d.mode === "dark")) {
    return { type: "mode", mode: d.mode };
  }
  if (d.type === "link" && typeof d.url === "string") {
    return { type: "link", url: d.url.slice(0, LINK_MAX + 1) }; // one over: refused, not shortened
  }
  if (d.type === "blocked" && typeof d.url === "string" && typeof d.directive === "string") {
    return { type: "blocked", url: d.url.slice(0, 2_000), directive: d.directive.slice(0, 64) };
  }
  return null;
}

/** Tells a page or drawing the app's mode changed, so it follows without starting over. */
export function setFrameTheme(
  frame: HTMLIFrameElement,
  frameId: string,
  theme: "light" | "dark",
): void {
  frame.contentWindow?.postMessage({ mythraTheme: frameId, theme }, "*");
}

/** Asks a frame for its page as it looks now; `readFrameSnapshot` reads the answer. */
export function askForSnapshot(frame: HTMLIFrameElement, frameId: string): void {
  // "*": a sandboxed frame's origin is opaque, so no target origin can name it.
  frame.contentWindow?.postMessage({ mythraSnapshot: frameId }, "*");
}

/** A frame's snapshot, or null. The HTML is still what an agent wrote: never use it as it is. */
export function readFrameSnapshot(
  e: FrameEvent,
  frameWindow: unknown,
  frameId: string,
): { html: string; height: number; blank: boolean } | null {
  const d = fromFrame(e, frameWindow, frameId);
  if (d?.type !== "snapshot" || typeof d.html !== "string") return null;
  const height = typeof d.height === "number" && Number.isFinite(d.height) ? d.height : 0;
  return {
    html: d.html,
    height: Math.max(0, Math.min(height, MAX_HEIGHT)),
    blank: d.blank === true,
  };
}
