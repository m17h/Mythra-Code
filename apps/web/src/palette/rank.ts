// The palette's search (keyboard.md › Ctrl+K): which items match what you typed, in what order, and
// which letters to mark. Pure and synchronous, so results re-rank on every keystroke with no motion
// and nothing to wait for (motion.md › Palette).

/** What the ranker reads from an item; the palette's items carry more (icons, actions). */
export interface Rankable {
  group: string;
  /** The words the row shows; matches here count most and are marked. */
  label: string;
  /** A second line of searchable words (a thread's project, an agent's thread). */
  sub?: string | undefined;
  /** Other words that find the item but aren't shown ("desk" for the Inbox). */
  keywords?: readonly string[] | undefined;
  /** Shown when nothing is typed. */
  suggested?: boolean | undefined;
}

/** [start, end) of the label to mark, in UTF-16 units. */
export type Mark = readonly [number, number];

export interface Ranked<T> {
  item: T;
  score: number;
  marks: Mark[];
}

export interface RankedGroup<T> {
  group: string;
  items: Ranked<T>[];
  /** How many more matched than the group shows. */
  more: number;
}

export interface RankOptions {
  /** Group order with nothing typed, and between groups whose best matches tie. */
  groups: readonly string[];
  /** The most rows a group shows while searching (unlisted groups show every match). */
  limits?: Readonly<Record<string, number>>;
  /** Weights per group: a command and a thread title that match equally well put the command first. */
  weights?: Readonly<Record<string, number>>;
}

// One tier per way of matching, so a better kind of match always outranks a worse one; the small
// penalties inside a tier prefer shorter labels and earlier positions. Initials ("nt" → "New
// thread") beat letters found in the middle of a word ("age*nt*s").
const EXACT = 1000;
const PREFIX = 900;
const WORD = 800;
const INITIALS = 700;
const INSIDE = 600;
const SCATTERED = 400;

/** How much a match counts by where it was found. */
const IN_KEYWORDS = 0.8;
const IN_SUB = 0.6;

/**
 * Case and accents folded away, one UTF-16 unit for one, so every index still points at the same
 * letter of the original (the marks are drawn on the original).
 */
export function fold(text: string): string {
  if (/^\p{ASCII}*$/u.test(text)) return text.toLowerCase();
  let out = "";
  for (const c of text.split("")) {
    const lower = (c.normalize("NFD")[0] ?? c).toLowerCase();
    out += lower.length === 1 ? lower : c;
  }
  return out;
}

const SEP = /[\s\-_/\\.:,;()[\]{}'"`“”‘’·|#@+]/;
const isSep = (c: string | undefined) => c === undefined || SEP.test(c);

interface Prepared {
  t: string;
  /** Where words start: after a separator, at a camelCase hump, where letters and digits meet. */
  starts: boolean[];
}

// Labels are folded once, not on every keystroke: a palette over a thousand threads re-ranks in
// well under a frame.
const prepared = new Map<string, Prepared>();

function prepare(text: string): Prepared {
  const known = prepared.get(text);
  if (known) return known;
  const t = fold(text);
  const starts: boolean[] = [];
  for (let i = 0; i < t.length; i++) {
    const prev = t[i - 1];
    const here = t[i];
    if (isSep(here)) {
      starts.push(false);
      continue;
    }
    const hump = /[a-z]/.test(text[i - 1] ?? "") && /[A-Z]/.test(text[i] ?? "");
    const digit = prev !== undefined && /\d/.test(here ?? "") !== /\d/.test(prev);
    starts.push(isSep(prev) || hump || digit);
  }
  if (prepared.size > 5000) prepared.clear();
  const p = { t, starts };
  prepared.set(text, p);
  return p;
}

interface Hit {
  score: number;
  marks: Mark[];
}

const cap = (n: number, max: number) => Math.min(n, max);

/** Joins adjacent points into runs. */
function runs(points: readonly number[]): Mark[] {
  const out: [number, number][] = [];
  for (const p of points) {
    const last = out.at(-1);
    if (last && last[1] === p) last[1] = p + 1;
    else out.push([p, p + 1]);
  }
  return out;
}

/**
 * How well `q` (folded, trimmed) matches `text`, or null. Tiers: the whole text, its start, the
 * start of a word, the initials of its words, anywhere inside, then its letters in order, kept
 * close together.
 */
export function matchText(q: string, text: string): Hit | null {
  if (!q) return null;
  const { t, starts } = prepare(text);
  if (q.length > t.length) return null;
  const extra = t.length - q.length;
  if (t === q) return { score: EXACT, marks: [[0, t.length]] };
  if (t.startsWith(q)) return { score: PREFIX - cap(extra * 0.5, 50), marks: [[0, q.length]] };
  let first = -1;
  for (let at = t.indexOf(q); at >= 0; at = t.indexOf(q, at + 1)) {
    if (first < 0) first = at;
    if (starts[at]) {
      const score = WORD - cap(at, 50) - cap(extra * 0.2, 30);
      return { score, marks: [[at, at + q.length]] };
    }
  }
  if (!q.includes(" ")) {
    // The initials of its words, in order, from the first word; each word skipped costs.
    const heads: number[] = [];
    for (let i = 0; i < t.length && heads.length < q.length; i++) {
      if (starts[i] && t[i] === q[heads.length]) heads.push(i);
    }
    const last = heads.at(-1) ?? 0;
    if (heads.length === q.length && heads[0] === 0) {
      let skipped = -q.length;
      let after = 0;
      starts.forEach((s, i) => {
        if (s && i <= last) skipped++;
        else if (s) after++;
      });
      const score = INITIALS - skipped * 60 - cap(after * 2, 20);
      return { score, marks: runs(heads) };
    }
  }
  if (first >= 0) {
    const score = INSIDE - cap(first, 50) - cap(extra * 0.2, 30);
    return { score, marks: [[first, first + q.length]] };
  }
  if (q.includes(" ")) return null;
  // Its letters in order, each taken at a nearby word start when there is one.
  if (q.length < 2) return null;
  const points: number[] = [];
  let from = 0;
  for (const c of q) {
    let at = t.indexOf(c, from);
    if (at < 0) return null;
    for (let i = at; i <= at + 3 && i < t.length; i++) {
      if (t[i] === c && starts[i]) {
        at = i;
        break;
      }
    }
    points.push(at);
    from = at + 1;
  }
  const firstAt = points[0] ?? 0;
  const span = (points.at(-1) ?? 0) - firstAt + 1;
  // Strewn over more than three times its own length, it's noise, not a match.
  if (span > q.length * 3 + 2) return null;
  let bonus = 0;
  points.forEach((p, i) => {
    if (starts[p]) bonus += 12;
    if (i > 0 && points[i - 1] === p - 1) bonus += 8;
  });
  const score = SCATTERED - 120 - (span - q.length) * 6 - cap(firstAt, 30) + cap(bonus, 110);
  return { score: Math.max(1, Math.min(score, SCATTERED)), marks: runs(points) };
}

/** The best way one word of the query matches an item: its label, its keywords or its second line. */
function matchTerm(term: string, item: Rankable): Hit | null {
  let best = matchText(term, item.label);
  for (const k of item.keywords ?? []) {
    const hit = matchText(term, k);
    if (hit && hit.score * IN_KEYWORDS > (best?.score ?? 0))
      best = { score: hit.score * IN_KEYWORDS, marks: [] };
  }
  const sub = item.sub ? matchText(term, item.sub) : null;
  if (sub && sub.score * IN_SUB > (best?.score ?? 0))
    best = { score: sub.score * IN_SUB, marks: [] };
  return best;
}

function mergeMarks(marks: readonly Mark[]): Mark[] {
  const out: [number, number][] = [];
  for (const [s, e] of [...marks].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/**
 * How well a whole query matches an item, or null. Every word of the query has to match somewhere
 * on the item (the score is their average); typed as a phrase that's in the label, the phrase
 * counts if it scores better.
 */
export function matchItem(query: string, item: Rankable): Hit | null {
  const q = fold(query.trim()).replace(/\s+/g, " ");
  if (!q) return null;
  const terms = q.split(" ");
  let total = 0;
  let marks: Mark[] | null = [];
  for (const term of terms) {
    const hit = matchTerm(term, item);
    if (!hit) {
      marks = null;
      break;
    }
    total += hit.score;
    marks.push(...hit.marks);
  }
  const words = marks ? { score: total / terms.length, marks: mergeMarks(marks) } : null;
  const phrase = terms.length > 1 ? matchText(q, item.label) : null;
  if (phrase && phrase.score >= INSIDE && phrase.score >= (words?.score ?? 0)) return phrase;
  return words;
}

/**
 * The palette's results. Nothing typed: the suggested items in their own order, by group. Typed:
 * every match, best first inside each group, the groups ordered by their best match (so the top
 * row is the best match overall), each group cut to its limit with the rest counted.
 */
export function rankPalette<T extends Rankable>(
  items: readonly T[],
  query: string,
  options: RankOptions,
): RankedGroup<T>[] {
  const order = (g: string) => {
    const i = options.groups.indexOf(g);
    return i < 0 ? options.groups.length : i;
  };
  const byGroup = new Map<string, Ranked<T>[]>();
  const add = (r: Ranked<T>) => {
    const list = byGroup.get(r.item.group);
    if (list) list.push(r);
    else byGroup.set(r.item.group, [r]);
  };
  if (!query.trim()) {
    for (const item of items) if (item.suggested) add({ item, score: 0, marks: [] });
    return [...byGroup.entries()]
      .sort(([a], [b]) => order(a) - order(b))
      .map(([group, list]) => ({ group, items: list, more: 0 }));
  }
  const index = new Map<T, number>();
  items.forEach((item, i) => {
    index.set(item, i);
    const hit = matchItem(query, item);
    if (hit)
      add({ item, score: hit.score * (options.weights?.[item.group] ?? 1), marks: hit.marks });
  });
  const groups = [...byGroup.entries()].map(([group, list]) => {
    list.sort((a, b) => b.score - a.score || (index.get(a.item) ?? 0) - (index.get(b.item) ?? 0));
    const limit = options.limits?.[group] ?? Number.POSITIVE_INFINITY;
    return { group, items: list.slice(0, limit), more: Math.max(0, list.length - limit) };
  });
  return groups.sort(
    (a, b) =>
      (b.items[0]?.score ?? 0) - (a.items[0]?.score ?? 0) || order(a.group) - order(b.group),
  );
}

/** The label cut into plain and marked parts, for drawing. */
export function markParts(
  label: string,
  marks: readonly Mark[],
): { text: string; mark: boolean }[] {
  const out: { text: string; mark: boolean }[] = [];
  let at = 0;
  for (const [s, e] of marks) {
    if (s < at || e > label.length) continue;
    if (s > at) out.push({ text: label.slice(at, s), mark: false });
    out.push({ text: label.slice(s, e), mark: true });
    at = e;
  }
  if (at < label.length) out.push({ text: label.slice(at), mark: false });
  return out;
}
