/**
 * Marks the words a conversation search matched (03 P17) with the CSS Custom
 * Highlight API: no DOM is changed, so React's rows and the streaming text
 * stay untouched. Browsers without the API (Safari before 17.2, Chrome before
 * 105) fall back to a soft tint on the matched entry (see transcript.css).
 */

const HIT = "conv-search";
const CURRENT = "conv-search-current";
/** A pathological query ("e") in a long thread must not build 50k ranges. */
const MAX_RANGES = 1500;

type HighlightCtor = new (...ranges: Range[]) => unknown;
type HighlightRegistry = { set(name: string, highlight: unknown): void; delete(name: string): boolean };

function registry(): { Highlight: HighlightCtor; highlights: HighlightRegistry } | null {
  if (typeof window === "undefined" || typeof CSS === "undefined") return null;
  const highlights = (CSS as unknown as { highlights?: HighlightRegistry }).highlights;
  const Highlight = (window as unknown as { Highlight?: HighlightCtor }).Highlight;
  return highlights && typeof Highlight === "function" ? { Highlight, highlights } : null;
}

export function searchHighlightSupported(): boolean {
  return registry() !== null;
}

export function clearSearchHighlights(): void {
  const api = registry();
  if (!api) return;
  api.highlights.delete(HIT);
  api.highlights.delete(CURRENT);
}

/**
 * Paints every occurrence of `query` under `root`. The first occurrence inside
 * `current` (the entry the bar's "N of M" points at) gets the stronger mark
 * and is returned so the caller can bring it into view.
 */
export function paintSearchHighlights(root: HTMLElement, query: string, current: HTMLElement | null): Range | null {
  const api = registry();
  const needle = query.trim().toLowerCase();
  if (!api || !needle) {
    clearSearchHighlights();
    return null;
  }
  const hits: Range[] = [];
  const currentHits: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || !node.nodeValue || node.nodeValue.length < needle.length) return NodeFilter.FILTER_REJECT;
      if (parent.closest(".ui-button, .ui-icon-button, .ui-menu, [aria-hidden='true'], .sr-only, svg, style, script")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let total = 0;
  for (let node = walker.nextNode(); node && total < MAX_RANGES; node = walker.nextNode()) {
    const text = node.nodeValue ?? "";
    const lower = text.toLowerCase();
    // Lower-casing can change length for a few scripts; such text is skipped.
    if (lower.length !== text.length) continue;
    const inCurrent = Boolean(current && current.contains(node));
    for (let at = lower.indexOf(needle); at >= 0 && total < MAX_RANGES; at = lower.indexOf(needle, at + needle.length)) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      (inCurrent && currentHits.length === 0 ? currentHits : hits).push(range);
      total += 1;
    }
  }
  api.highlights.set(HIT, new api.Highlight(...hits));
  api.highlights.set(CURRENT, new api.Highlight(...currentHits));
  return currentHits[0] ?? null;
}
