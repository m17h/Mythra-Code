// A page as pixels, for the agent that made it. The page is drawn once more in the same sandboxed frame
// as in the conversation, and its snapshot (share/snapshot.ts) has everything inside it: styles, fonts,
// pictures, canvases as images, no scripts. An SVG picture can hold such a page, and a canvas can draw
// that, so nothing the agent wrote ever runs outside its frame.
import { VISUAL_CHECK, type VisualCheckFacts, type VisualMode } from "@mythra/protocol";
import { snapshotFrame } from "../share/snapshot.ts";
import { staticPage } from "../share/static.ts";
import { describeBlocked, GUTTER, harmless } from "../timeline/visuals/Frame.tsx";
import { renderMermaid } from "../timeline/visuals/mermaid.ts";
import { visualFonts } from "../timeline/visuals/useVisualFonts.ts";
import { type FrameMessage, frameTokens, loadFrameFonts } from "../visuals/index.ts";

/** A page may fetch nothing, so what it draws after it loads comes from its own timers. */
const SETTLE_MS = 900;

/**
 * Animations at their end: a picture starts them over, and a page that fades in would be blank. And in
 * a picture `:root` is the drawing around the page, so what's said of it is said of `<html>`.
 */
const STILL_CSS =
  "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition:none!important}html{min-height:100%;box-sizing:border-box}";
/** A diagram has no page of its own behind it: it's drawn on the conversation. */
const surface = () => /--bg-content:\s*([^;]+)/.exec(frameTokens())?.[1] ?? "Canvas";
const ofPage = (css: string) => css.replace(/:root\b/g, ":is(html,.mythra-root)");

/** A saved page as an SVG picture's source. */
export function pageInSvg(page: string, width: number, height: number): string {
  const doc = new DOMParser().parseFromString(page, "text/html");
  for (const s of doc.querySelectorAll("style")) s.textContent = ofPage(s.textContent ?? "");
  const still = doc.createElement("style");
  still.textContent = `@layer mythra-still{html{background:${surface()}}}${STILL_CSS}`;
  doc.head.append(still);
  const xml = new XMLSerializer()
    .serializeToString(doc.documentElement)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: XML can't hold them, HTML can
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f￾￿]/g, "");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${xml}</foreignObject></svg>`;
}

async function draw(svg: string, width: number, height: number, scale: number): Promise<string> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("The page couldn't be drawn as a picture."));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.max(1, Math.round(height * scale));
  const cx = canvas.getContext("2d");
  if (!cx) throw new Error("The page couldn't be drawn as a picture.");
  const paint = () => {
    cx.clearRect(0, 0, canvas.width, canvas.height);
    cx.drawImage(img, 0, 0, canvas.width, canvas.height);
  };
  paint();
  // Pictures and fonts inside it are decoded on the first paint, and can miss it.
  await new Promise((r) => setTimeout(r, 120));
  paint();
  return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
}

export interface PagePicture {
  pngBase64: string;
  facts: VisualCheckFacts;
}

export async function picturePage(
  v: { kind: string; title: string; content: string; mode: VisualMode },
  /** The conversation's column in this window. */
  column: number = VISUAL_CHECK.width,
): Promise<PagePicture> {
  const { chat, code } = visualFonts();
  const fonts = await loadFrameFonts(chat, code);
  const errors: string[] = [];
  const blocked: string[] = [];
  let shown = v.mode;
  const add = (list: string[], message: string) => {
    const said = message.slice(0, VISUAL_CHECK.messageChars);
    if (list.length < VISUAL_CHECK.messages && !list.includes(said)) list.push(said);
  };
  const onMessage = (m: FrameMessage) => {
    if (m.type === "error" || m.type === "console") add(errors, m.message);
    else if (m.type === "mode") shown = m.mode;
    else if (m.type === "blocked" && !harmless(m)) {
      const { what, host } = describeBlocked(m);
      add(blocked, `${what} from ${host}`);
    }
  };
  const ours = v.kind === "mermaid";
  const kind = v.kind === "chart" || v.kind === "html" ? v.kind : "svg";
  const content = ours ? await renderMermaid(v.content, v.mode, fonts) : v.content;
  const page = await snapshotFrame(kind, v.title, content, v.mode, {
    fonts,
    ours,
    width: column + 2 * GUTTER,
    gutter: GUTTER,
    settleMs: SETTLE_MS,
    onMessage,
  });
  const most = Math.floor(VISUAL_CHECK.height / page.scale);
  const height = Math.max(1, Math.min(page.height, most));
  const svg = pageInSvg(staticPage(page.html, v.mode), page.width, height);
  return {
    pngBase64: await draw(svg, page.width, height, page.scale),
    facts: {
      mode: shown,
      width: Math.max(1, Math.round(page.width - (page.filled ? 0 : 2 * GUTTER))),
      height: Math.round(page.height),
      cut: page.height > most,
      blank: page.blank,
      errors,
      blocked,
    },
  };
}
