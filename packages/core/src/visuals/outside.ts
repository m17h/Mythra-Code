// What a page an agent is about to show would load from the web. Visuals have no network
// (protocol.md §5.5a), so a script or stylesheet from a CDN means a page that doesn't work: the agent
// hears it before the user sees it. This only reads the source to help the agent; what keeps the page
// off the network is the frame's sandbox and CSP, whatever this misses.

const TAG = /<(script|link|img|image|video|audio|source|iframe)\b[^>]*>/gi;
const URL_IN = /\b(?:src|href)\s*=\s*["']?((?:https?:)?\/\/[^"'\s>]+)/i;
const IMPORT = /@import\s+(?:url\(\s*)?["']?((?:https?:)?\/\/[^"'\s);]+)/gi;
const BACKGROUND = /\burl\(\s*["']?((?:https?:)?\/\/[^"'\s)]+)/gi;
/** Every page gets the user's own fonts, so nothing is lost without these. */
const FONTS = /^(?:https?:)?\/\/fonts\.(?:googleapis|gstatic)\.com\b/i;

export interface Outside {
  /** Scripts and stylesheets: without them the page doesn't work. */
  needs: string[];
  /** Pictures and the like: a gap, and the rest of the page is fine. */
  misses: string[];
}

export function outsideLoads(html: string): Outside {
  const source = html.replace(/<!--[\s\S]*?-->/g, "");
  const needs = new Set<string>();
  const misses = new Set<string>();
  for (const [tag, name = ""] of source.matchAll(TAG)) {
    const url = URL_IN.exec(tag)?.[1];
    if (!url || FONTS.test(url)) continue;
    const kind = name.toLowerCase();
    if (kind === "script") needs.add(url);
    else if (kind !== "link") misses.add(url);
    else if (/\brel\s*=\s*["']?stylesheet/i.test(tag)) needs.add(url);
  }
  for (const [, url = ""] of source.matchAll(IMPORT)) if (!FONTS.test(url)) needs.add(url);
  for (const [, url = ""] of source.matchAll(BACKGROUND)) {
    if (!FONTS.test(url) && !needs.has(url)) misses.add(url);
  }
  return { needs: [...needs].slice(0, 5), misses: [...misses].slice(0, 5) };
}
