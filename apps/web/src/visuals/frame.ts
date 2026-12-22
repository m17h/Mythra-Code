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
// The page hosting the frame must also keep its own `frame-src` to the frame origin, because a
// frame may still try to navigate itself; that navigation is checked against the page's policy.
import { ChartSpec, type VisualKind } from "@mythra/protocol";
import { chartConfig } from "./chart.ts";
import { type FrameFonts, fontScript, fontStyle, MERMAID_CONFIG, scriptJson } from "./fonts.ts";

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
  /** The pinned Chart.js UMD source (needed for `chart`). */
  chart?: string;
}

export interface FrameOptions {
  /** Ties the frame's messages to this frame (`readFrameMessage`). */
  frameId: string;
  theme: "light" | "dark";
  /** The user's Chat and Code fonts, embedded (`loadFrameFonts`). */
  fonts: FrameFonts;
  /** Series colours for charts; a neutral default otherwise. */
  palette?: readonly string[];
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

/**
 * Reports the content's height, any script error and anything the CSP blocked (a page that tried the
 * network) to the parent, tagged with the frame id. Asked by the parent (`askForSnapshot`), it also
 * answers with the page as it looks once its fonts are in and a chart is drawn: each canvas as a
 * picture, each stylesheet as it is after fonts.ts changed it, and only the fonts it uses.
 */
function prelude(frameId: string): string {
  return `<script>(()=>{const id=${scriptJson(frameId)};let last=-1;
const post=(m)=>parent.postMessage(Object.assign({mythraFrame:id},m),"*");
const size=()=>{const h=Math.ceil(document.documentElement.getBoundingClientRect().height);if(h!==last){last=h;post({type:"size",height:h});}};
new ResizeObserver(size).observe(document.documentElement);addEventListener("load",size);
addEventListener("error",(e)=>post({type:"error",message:String(e.message||"Script error")}));
addEventListener("securitypolicyviolation",(e)=>post({type:"blocked",url:String(e.blockedURI||""),directive:String(e.effectiveDirective||"")}));
addEventListener("message",async(e)=>{if(e.source!==parent||!e.data||e.data.mythraSnapshot!==id)return;
await globalThis.__mythraDrawn;await document.fonts.ready;
const page=document.documentElement.cloneNode(true),to=page.querySelectorAll("canvas");
document.querySelectorAll("canvas").forEach((c,i)=>{try{const p=document.createElement("img"),r=c.getBoundingClientRect();p.src=c.toDataURL();p.width=Math.round(r.width);p.height=Math.round(r.height);p.style.cssText=c.style.cssText;to[i].replaceWith(p);}catch{}});
const css=page.querySelectorAll("style"),name=(f,w,s)=>[f.replace(/["']/g,""),w,s].join();
const used=new Set([...document.fonts].filter((f)=>f.status==="loaded").map((f)=>name(f.family,f.weight,f.style)));
document.querySelectorAll("style").forEach((s,i)=>{if(s.sheet)css[i].textContent=[...s.sheet.cssRules].filter((r)=>s.id!=="mythra-fonts"||used.has(name(...["family","weight","style"].map((p)=>r.style.getPropertyValue("font-"+p))))).map((r)=>r.cssText).join(" ");});
post({type:"snapshot",html:page.outerHTML,height:Math.ceil(document.documentElement.getBoundingClientRect().height)});});
globalThis.__mythraFail=(m)=>{post({type:"error",message:String(m)});const p=document.createElement("pre");p.className="mythra-error";p.textContent=String(m);document.body.append(p);};
})();</script>`;
}

function body(v: VisualSource, libs: FrameLibraries, o: FrameOptions): string {
  switch (v.kind) {
    case "html":
      return v.content;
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
${inlineLibrary("Chart.js", libs.chart)}
<script>globalThis.__mythraDrawn=(async()=>{try{const cfg=${scriptJson(chartConfig(spec, o.theme, o.palette))};${o.chartScale ? `cfg.options.devicePixelRatio=${Number(o.chartScale)};` : ""}const unit=${scriptJson(spec.unit?.trim() ?? "")};
if(unit){const fmt=(v)=>v+" "+unit;cfg.options.plugins.tooltip={callbacks:{label:(c)=>(c.dataset.label?c.dataset.label+": ":"")+c.formattedValue+" "+unit}};
const axis=cfg.options.indexAxis==="y"?"x":"y";if(cfg.options.scales&&cfg.options.scales[axis])Object.assign(cfg.options.scales[axis].ticks,{callback:fmt});}
Chart.defaults.font.family=${scriptJson(o.fonts.text)};await __mythraFonts();
new Chart(document.getElementById("mythra-chart"),cfg);}catch(e){__mythraFail(e&&e.message||e);}})();</script>`;
    }
  }
}

const baseStyle = (fonts: FrameFonts) => `html,body{margin:0;padding:0;background:transparent}
html{forced-color-adjust:none}
body{font:14px/1.45 ${fonts.text};overflow-wrap:anywhere}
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
  const doc = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(FRAME_CSP)}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="${scheme}">
<title>${escapeHtml(v.title)}</title>
${fontStyle(o.fonts)}
<style>${baseStyle(o.fonts)}</style>
${prelude(o.frameId)}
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
  | { type: "size"; height: number }
  | { type: "error"; message: string }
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
    return { type: "size", height: Math.max(0, Math.min(d.height, MAX_HEIGHT)) };
  }
  if (d.type === "error" && typeof d.message === "string") {
    return { type: "error", message: d.message.slice(0, 2_000) };
  }
  if (d.type === "blocked" && typeof d.url === "string" && typeof d.directive === "string") {
    return { type: "blocked", url: d.url.slice(0, 2_000), directive: d.directive.slice(0, 64) };
  }
  return null;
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
): { html: string; height: number } | null {
  const d = fromFrame(e, frameWindow, frameId);
  if (d?.type !== "snapshot" || typeof d.html !== "string") return null;
  const height = typeof d.height === "number" && Number.isFinite(d.height) ? d.height : 0;
  return { html: d.html, height: Math.max(0, Math.min(height, MAX_HEIGHT)) };
}
