// One shared, hidden renderer frame for Mermaid. mermaid.min.js is 5.7 MB; inlining it into every
// diagram's frame would parse it once per diagram. Instead it is inlined once, into one sandboxed
// frame built by the same `buildVisualFrame` (its CSP, `allow-scripts` only, never
// `allow-same-origin`) and loaded the same way (the frame origin, or srcdoc in a browser), which
// turns Mermaid source into SVG. Each diagram then shows that SVG in its own sandboxed svg frame,
// like any other visual. Renders run one at a time (Mermaid's render isn't re-entrant) and results
// are cached by theme, fonts and source. Mermaid sizes boxes to their text, so the renderer measures
// in the same embedded fonts the diagram is shown in.
import {
  buildVisualFrame,
  type FrameFonts,
  loadFrameDocument,
  loadFrameLibraries,
  MERMAID_CONFIG,
} from "../../visuals/index.ts";

export const RENDERER_ID = "mythra-mermaid-renderer";
const READY_TIMEOUT_MS = 30_000;
const RENDER_TIMEOUT_MS = 20_000;
const CACHE_MAX = 100;

type Theme = "light" | "dark";
type Reply = { type: "ready" } | { type: "mermaid"; req: number; svg?: string; error?: string };

/**
 * The renderer's own script: answers `{mythraRender, req, source, theme, text, code, faces?}` from
 * its parent only. `faces` comes when the fonts changed since the last request.
 */
const LISTENER = `(()=>{const ID=${JSON.stringify(RENDERER_ID)};let n=0;const config=${MERMAID_CONFIG};
const post=(m)=>parent.postMessage(Object.assign({mythraFrame:ID},m),"*");
addEventListener("message",async(e)=>{if(e.source!==parent)return;const d=e.data;
if(!d||d.mythraRender!==ID||typeof d.source!=="string")return;
try{if(typeof d.faces==="string")document.getElementById("mythra-fonts").textContent=d.faces;
await __mythraFonts(d.text,d.code);mermaid.initialize(config(d.theme,d.text,d.code));
const r=await mermaid.render("mythra-d"+(++n),d.source);post({type:"mermaid",req:d.req,svg:r.svg});}
catch(err){post({type:"mermaid",req:d.req,error:String(err&&err.message||err)});}});
post({type:"ready"});})();`;

/** The renderer frame's document and attributes (exported for the attribute test). */
export function rendererFrame(mermaidSource: string, fonts: FrameFonts) {
  // Inlined as a classic script, so it must not end or confuse the element (frame.ts does the same).
  if (/<\/?script/i.test(mermaidSource)) throw new Error("Mermaid can't be inlined safely.");
  return buildVisualFrame(
    {
      kind: "html",
      title: "Diagram renderer",
      content: `<script>${mermaidSource}</script><script>${LISTENER}</script>`,
    },
    {},
    { frameId: RENDERER_ID, theme: "light", fonts },
  );
}

let frame: HTMLIFrameElement | null = null;
let ready: Promise<Window> | null = null;
let chain: Promise<unknown> = Promise.resolve();
let nextReq = 1;
/** The faces the renderer has now. */
let faces = "";
const waiting = new Map<number, (r: Extract<Reply, { type: "mermaid" }>) => void>();
let onReady: (() => void) | null = null;
const cache = new Map<string, Promise<string>>();

function onMessage(e: MessageEvent) {
  if (!frame || e.source !== frame.contentWindow || e.origin !== "null") return;
  const d = e.data as (Reply & { mythraFrame?: unknown }) | null;
  if (!d || typeof d !== "object" || d.mythraFrame !== RENDERER_ID) return;
  if (d.type === "ready") onReady?.();
  else if (d.type === "mermaid" && typeof d.req === "number") waiting.get(d.req)?.(d);
}

function timeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s.`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (err) => {
        clearTimeout(t);
        reject(err);
      },
    );
  });
}

function ensureRenderer(fonts: FrameFonts): Promise<Window> {
  if (ready) return ready;
  ready = (async () => {
    const { mermaid } = await loadFrameLibraries("mermaid");
    const attrs = rendererFrame(mermaid ?? "", fonts);
    faces = fonts.faces;
    const f = document.createElement("iframe");
    f.setAttribute("sandbox", attrs.sandbox);
    f.setAttribute("referrerpolicy", attrs.referrerPolicy);
    f.setAttribute("allow", attrs.allow);
    f.setAttribute("aria-hidden", "true");
    f.tabIndex = -1;
    f.title = attrs.title;
    // Laid out (Mermaid measures text) but off screen and invisible.
    Object.assign(f.style, {
      position: "fixed",
      left: "-10000px",
      top: "0",
      width: "1200px",
      height: "800px",
      border: "0",
      visibility: "hidden",
      pointerEvents: "none",
    });
    const loaded = new Promise<void>((resolve) => {
      onReady = resolve;
    });
    window.addEventListener("message", onMessage);
    loadFrameDocument(f, attrs.doc);
    frame = f;
    document.body.append(f);
    await timeout(loaded, READY_TIMEOUT_MS, "Loading the diagram renderer");
    if (!f.contentWindow) throw new Error("The diagram renderer closed.");
    return f.contentWindow;
  })();
  ready.catch(() => {
    // A failed load can be tried again by the next diagram.
    frame?.remove();
    frame = null;
    ready = null;
    window.removeEventListener("message", onMessage);
  });
  return ready;
}

async function renderNow(source: string, theme: Theme, fonts: FrameFonts): Promise<string> {
  const win = await ensureRenderer(fonts);
  const req = nextReq++;
  const reply = new Promise<Extract<Reply, { type: "mermaid" }>>((resolve) => {
    waiting.set(req, resolve);
  });
  const { text, code } = fonts;
  const changed = fonts.faces === faces ? {} : { faces: fonts.faces };
  faces = fonts.faces;
  win.postMessage({ mythraRender: RENDERER_ID, req, source, theme, text, code, ...changed }, "*");
  try {
    const r = await timeout(reply, RENDER_TIMEOUT_MS, "Drawing the diagram");
    if (typeof r.svg === "string") return r.svg;
    throw new Error(r.error || "Mermaid couldn't draw this diagram.");
  } finally {
    waiting.delete(req);
  }
}

/** SVG for a Mermaid diagram, drawn in the shared renderer. */
export function renderMermaid(source: string, theme: Theme, fonts: FrameFonts): Promise<string> {
  const key = `${theme}\n${fonts.text}\n${fonts.code}\n${source}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit); // most recently used last
    return hit;
  }
  const result = chain.then(() => renderNow(source, theme, fonts));
  chain = result.catch(() => {});
  cache.set(key, result);
  result.catch(() => cache.delete(key));
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return result;
}
