// The part of a message around what was searched for, as one line to read: Markdown's marks go, its
// words stay.
import { marksOf, type Term, wordsOf } from "./terms.ts";

export interface Snippet {
  snippet: string;
  marks: [number, number][];
}

/** Two lines of the palette, and what's shown before the first match. */
const LENGTH = 180;
const LEAD = 40;

export function plain(markdown: string): string {
  return markdown
    .replace(/^[ \t]*(```|~~~).*$/gm, " ")
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}|>|[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, "")
    .replace(/^[ \t]*\|?[-:| \t]*-{3}[-:| \t]*$/gm, " ")
    .replace(/[ \t]*\|[ \t]*/g, " ")
    .replace(/\*\*|__(?=\S)|(?<=\S)__|`/g, "")
    .replace(/(?<!\w)\*(?=\w)|(?<=[\w.!?])\*(?!\w)/g, "")
    .replace(/<\/?(?:mark|kbd|br|sub|sup|b|i|em|strong)\s*\/?>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function snippetOf(markdown: string, terms: readonly Term[]): Snippet {
  const read = plain(markdown);
  // Found only in what was taken out, such as a link's address: then the text as it is.
  return cut(read, terms) ?? cut(markdown.replace(/\s+/g, " ").trim(), terms) ?? whole(read);
}

const whole = (text: string): Snippet => ({
  snippet: text.length > LENGTH ? `${text.slice(0, LENGTH).trimEnd()}…` : text,
  marks: [],
});

/** Where most of the terms are near each other; null when one isn't in the text at all. */
function cut(text: string, terms: readonly Term[]): Snippet | null {
  const words = wordsOf(text);
  const found = terms.map((t) => marksOf(words, t));
  if (found.some((marks) => marks.length === 0)) return null;
  const all = found
    .flatMap((marks, term) => marks.map((m) => ({ ...m, term })))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  let best = 0;
  let most = 0;
  for (let i = 0, to = 0; i < all.length && most < terms.length; i++) {
    const room = (all[i]?.start ?? 0) + LENGTH - LEAD;
    to = Math.max(to, i);
    while ((all[to]?.end ?? Number.POSITIVE_INFINITY) <= room) to++;
    // The terms in reach. A message says one word many times, so only a few steps are looked at.
    const n = new Set(all.slice(i, Math.min(to, i + 50)).map((m) => m.term)).size;
    if (n > most) {
      most = n;
      best = i;
    }
  }

  const at = all[best]?.start ?? 0;
  const from = at <= LEAD ? 0 : (words.find((w) => w.start >= at - LEAD)?.start ?? at);
  const last = words.findLast((w) => w.end <= from + LENGTH);
  const to =
    text.length <= from + LENGTH ? text.length : Math.max(last?.end ?? 0, all[best]?.end ?? 0);
  const lead = from > 0 ? "…" : "";
  const shift = lead.length - from;
  const marks: [number, number][] = [];
  for (const m of all) {
    if (m.start < from || m.end > to) continue;
    const before = marks.at(-1);
    if (before && m.start + shift <= before[1]) before[1] = Math.max(before[1], m.end + shift);
    else marks.push([m.start + shift, m.end + shift]);
  }
  return { snippet: `${lead}${text.slice(from, to)}${to < text.length ? "…" : ""}`, marks };
}
