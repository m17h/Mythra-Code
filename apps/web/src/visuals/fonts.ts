// The fonts inside a visual's frame (decisions/0017, decisions 6 and 10): the user's Chat font for
// text and Code font for code, never one the computer happens to have. The frame can't load the app's
// files, so the @font-face rules go into its document with the fonts inside them (data: URLs, all its
// CSP allows). Only a script no bundled font covers reaches a font of the computer's own.
import { embeddedFontFaces } from "../theme/fontFaces.ts";
import { type FontId, fontStack } from "../theme/fonts.ts";

export interface FrameFonts {
  /** The font-family value for text. */
  text: string;
  /** The font-family value for code. */
  code: string;
  /** The @font-face rules for both, with the fonts inside. */
  faces: string;
}

/** The user's fonts, ready to put into a frame. Each file is read once. */
export async function loadFrameFonts(chat: FontId, code: FontId): Promise<FrameFonts> {
  // Without its font a visual is still worth showing, so a failed read isn't an error here.
  const faces = await embeddedFontFaces([chat, code]).catch(() => "");
  return { text: fontStack(chat), code: fontStack(code, "code"), faces };
}

/** Text safe inside a <script> element: the JSON can't close the element or open a comment. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// `system-(?:ui)` below: scripts/os-settings.test.mjs allows no plain mention of it in the UI's code.

/** The faces' own <style>, which the Mermaid renderer replaces when the fonts change. */
export const fontStyle = (f: FrameFonts) => `<style id="mythra-fonts">${f.faces}</style>`;

/**
 * Two things, before anything the agent wrote:
 * - `__mythraFonts()` resolves once the fonts can be measured and drawn: a canvas draws in whatever
 *   is ready at that moment, and Mermaid sizes its boxes once. The Mermaid renderer, which outlives
 *   a change of font, passes it the new ones.
 * - Pages and SVGs nearly always name fonts (the system font, then "Segoe UI" or Arial), which would
 *   hand the look to the computer. Every such list becomes the user's font: the Code font where it asked
 *   for a monospaced one, else the Chat font. A font the page brings itself (@font-face with a data:
 *   URL) stays first. It covers stylesheets, custom properties, style and font-family attributes, and
 *   what scripts add later; not text a page's own script draws on a canvas.
 */
export function fontScript(f: FrameFonts): string {
  return `<script>(()=>{let TEXT,CODE,ours,bundled;
const names=(v)=>(v.match(/"[^"]*"|'[^']*'|[^,]+/g)||[]).map((n)=>n.trim().replace(/^["']|["']$/g,"")).filter(Boolean);
const norm=(v)=>names(v).join().toLowerCase();
const use=(text,code)=>{TEXT=text;CODE=code;ours=[norm(text),norm(code)];bundled=new Set(ours.join().split(","));};
use(${scriptJson(f.text)},${scriptJson(f.code)});
globalThis.__mythraFonts=(text,code)=>{if(text)use(text,code);return Promise.all([TEXT,CODE].flatMap((s)=>[400,500,600,700].map((w)=>document.fonts.load(w+" 16px "+s)))).catch(()=>{});};
const GENERIC=/^(system-(?:ui)|-apple-system|blinkmacsystemfont|serif|sans-serif|monospace|cursive|fantasy|math|ui-[a-z-]+)$/i;
const KEEP=/var\\(|^\\s*(inherit|initial|unset|revert|revert-layer)?\\s*$/i;
const MONO=/mono|courier|consolas|menlo|\\bcode\\b/i;
const map=(v)=>{if(KEEP.test(v)||ours.some((o)=>norm(v).endsWith(o)))return v;
const list=names(v),generic=list.filter((n)=>GENERIC.test(n)).pop();
const own=new Set([...document.fonts].map((x)=>norm(x.family)));
const mine=list.filter((n)=>own.has(n.toLowerCase())&&!bundled.has(n.toLowerCase()));
return [...mine.map((n)=>JSON.stringify(n)),MONO.test(generic||list.join())?CODE:TEXT].join(", ");};
const put=(s,p,v)=>{const to=map(v);if(to!==v)s.setProperty(p,to,s.getPropertyPriority(p));};
const style=(s)=>{if(s.fontFamily)put(s,"font-family",s.fontFamily);
for(const p of [...s])if(p.startsWith("--")){const v=s.getPropertyValue(p);if(names(v).some((n)=>GENERIC.test(n))&&CSS.supports("font-family",v))put(s,p,v);}};
const fit=(s,selector)=>{if(globalThis.__mythraFit)globalThis.__mythraFit(s,selector);}; // prelude.ts: heights in vh
const rules=(list)=>{for(const r of list){if(r instanceof CSSFontFaceRule)continue;if(r.style){style(r.style);fit(r.style,r.selectorText);}if(r.cssRules)rules(r.cssRules);}};
const own=(s)=>{try{return s.cssRules;}catch{return [];}}; // a stylesheet from the web, refused: it has no rules to read
const sheets=()=>{for(const s of document.styleSheets)if(!/^mythra-/.test(s.ownerNode&&s.ownerNode.id||""))rules(own(s));};
const element=(e)=>{if(e.style){style(e.style);fit(e.style,e.localName);}const v=e.getAttribute("font-family");if(v){const to=map(v);if(to!==v)e.setAttribute("font-family",to);}};
const isStyle=(n)=>/^style$/i.test(n.nodeName);
new MutationObserver((all)=>{let css=false;for(const m of all){if(m.type==="attributes"){element(m.target);continue;}
if(isStyle(m.target))css=true;for(const n of m.addedNodes){if(n.nodeType!==1)continue;if(isStyle(n)||n.querySelector("style"))css=true;
element(n);n.querySelectorAll("[style],[font-family]").forEach(element);}}
if(css)sheets();}).observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:["style","font-family"]});
})();</script>`;
}

/**
 * Mermaid's configuration for a theme and the user's fonts, as the source of a function that runs
 * inside a frame. Mermaid has a font setting per diagram type (some named "Open Sans", some
 * "trebuchet ms"), so every one in its defaults is replaced, not only the global one, and a
 * diagram's own directive can't set it.
 */
export const MERMAID_CONFIG = `((theme,text,code)=>{
const fonts=(from)=>{const to={};for(const [k,v] of Object.entries(from||{})){
if(/FontFamily$/i.test(k)&&typeof v==="string")to[k]=text;
else if(k!=="themeVariables"&&v&&typeof v==="object"&&!Array.isArray(v)){const sub=fonts(v);if(Object.keys(sub).length)to[k]=sub;}}
return to;};
const base=mermaid.mermaidAPI.defaultConfig;
return {...fonts(base),secure:[...(base.secure||[]),"fontFamily"],railroad:{fontFamily:code},fontFamily:text,themeVariables:{fontFamily:text},
startOnLoad:false,securityLevel:"strict",suppressErrorRendering:true,theme:theme==="dark"?"dark":"default"};})`;
