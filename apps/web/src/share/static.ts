// What an agent drew, made safe to keep: no scripts, nothing that loads, nothing that navigates. The
// saved page's own policy and the frame's empty sandbox forbid all of that too.
import { FRAME_CSP } from "../visuals/index.ts";

/** The page of a visual allows nothing but its own styles, pictures and fonts. */
const STILL_CSP = FRAME_CSP.replace("script-src 'unsafe-inline'", "script-src 'none'");

const GONE =
  "script, noscript, iframe, frame, object, embed, link, base, meta, template, portal, foreignObject script";
const LOADS = new Set(["src", "srcset", "poster", "href", "xlink:href", "background", "data"]);
const inside = (url: string) => /^\s*(?:data:(?!text\/html)|#)/i.test(url);

/** CSS with everything it would load taken out; what's inside the file stays. */
export function quietCss(css: string): string {
  return css
    .replace(/@import[^;]*(?:;|$)/gi, "")
    .replace(/url\(\s*(["']?)([^)]*?)\1\s*\)/gi, (all, _q, url: string) =>
      inside(url) ? all : "none",
    );
}

function quiet(root: ParentNode): void {
  for (const el of root.querySelectorAll(GONE)) el.remove();
  for (const el of root.querySelectorAll("style")) el.textContent = quietCss(el.textContent ?? "");
  for (const el of root.querySelectorAll("*")) {
    for (const { name, value } of [...el.attributes]) {
      const key = name.toLowerCase();
      if (key.startsWith("on") || key === "action" || key === "formaction" || key === "srcdoc")
        el.removeAttribute(name);
      else if (LOADS.has(key) && !inside(value)) el.removeAttribute(name);
      else if (key === "style") el.setAttribute(name, quietCss(value));
    }
  }
}

/** Media queries for a mode settled as they were: a saved page keeps the mode it was drawn in. */
const settleMode = (css: string, mode: string) =>
  css.replace(/\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/gi, (_, asked: string) =>
    asked.toLowerCase() === mode ? "(min-width: 0px)" : "(max-width: 0px)",
  );

/** A frame's snapshot as a page of its own, for an `<iframe sandbox="" srcdoc>`. */
export function staticPage(html: string, mode: "light" | "dark", scale = 1): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  quiet(doc);
  // A page that can only be read in the other mode was shown in that one (visuals/prelude.ts).
  const shown = doc.documentElement.style.colorScheme || mode;
  for (const s of doc.querySelectorAll("style"))
    s.textContent = settleMode(s.textContent ?? "", shown);
  const styles = [...doc.head.querySelectorAll("style")].map((s) => s.outerHTML).join("");
  const root = doc.documentElement;
  const attrs = ["class", "style", "lang", "dir"]
    .filter((name) => root.hasAttribute(name))
    .map((name) => ` ${name}="${(root.getAttribute(name) ?? "").replace(/"/g, "&quot;")}"`)
    .join("");
  return `<!doctype html><html${attrs}><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${STILL_CSP}"><meta name="color-scheme" content="${mode}">${styles}<style>html{scrollbar-width:auto${scale < 1 ? `;zoom:${scale.toFixed(4)}` : ""}}</style></head>${doc.body.outerHTML}</html>`;
}

const px = (v: string | null | undefined): number | undefined => {
  const m = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/.exec(v ?? "");
  return m ? Number(m[1]) : undefined;
};

/**
 * The first `<svg>` in a frame's snapshot as a picture of its own, sized as the app shows it: its own
 * width, or as wide as the page. A picture sees none of the page around it, so the fonts it uses go
 * inside, and so does the text style it had from the frame. Null when there's no `<svg>`.
 */
export function svgPicture(
  markup: string,
  font: string,
): { src: string; width?: number | undefined; height?: number | undefined } | null {
  const doc = new DOMParser().parseFromString(markup, "text/html");
  const svg = doc.querySelector("svg");
  if (!svg) return null;
  quiet(doc);
  const box = (svg.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const [, , boxW, boxH] = box.length === 4 && box.every(Number.isFinite) ? box : [];
  const ratio = boxW && boxH ? boxH / boxW : undefined;
  const width = px(svg.getAttribute("width")) ?? px(svg.style.maxWidth) ?? (ratio ? 720 : 300);
  const height = px(svg.getAttribute("height")) ?? (ratio ? width * ratio : 150);
  if (!ratio) svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const faces = doc.getElementById("mythra-fonts")?.textContent;
  if (faces) {
    const style = doc.createElementNS("http://www.w3.org/2000/svg", "style");
    style.textContent = faces;
    svg.prepend(style);
  }
  // As attributes, which any style the drawing has of its own overrides.
  if (!svg.hasAttribute("font-family")) svg.setAttribute("font-family", font);
  if (!svg.hasAttribute("font-size")) svg.setAttribute("font-size", "14px");
  // On its own an <svg> needs a namespace and a size.
  svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const xml = new XMLSerializer().serializeToString(svg);
  return {
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`,
    width: Math.round(width),
    height: Math.round(height),
  };
}
