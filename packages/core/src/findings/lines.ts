// Where a finding's lines went (lifecycle.md §9.5): pure, from the lines as they were written about
// and Git's patch since. It always starts from there and never from the last place found, so what a
// later run puts back is found again, and nothing drifts from one near miss to the next.
import type { DiffSide, FileDiff } from "@mythra/protocol";

export type Hunk = FileDiff["hunks"][number];

/** The lines a finding was written about. They never change. */
export interface Anchor {
  readonly side: DiffSide;
  readonly startLine: number;
  readonly endLine: number;
  /** What they say, in order: all of them, or the first ones when there are many (`firstLines`). */
  readonly lines: readonly string[];
}

/** Where they are now. */
export interface Place {
  startLine: number;
  endLine: number;
  quote: string;
}

/** How much of the lines' text is kept. A finding on more of them keeps its whole range. */
const MAX_LINES = 40;
const MAX_CHARS = 4_000;
/** Letters and digits a block needs before finding the same text elsewhere means it moved there. */
const MOVED_MIN = 16;

const wordy = (s: string) => /[\p{L}\p{N}]/u.test(s);
const letters = (lines: readonly string[]) =>
  lines.reduce((n, s) => n + (s.match(/[\p{L}\p{N}]/gu)?.length ?? 0), 0);

/** The first lines that fit the bounds, whole; of a first one that doesn't (a minified file), its start. */
export function firstLines(lines: readonly string[]): string[] {
  let chars = 0;
  const end = lines.findIndex((s, i) => {
    chars += s.length + 1;
    return i >= MAX_LINES || chars > MAX_CHARS;
  });
  if (end === 0) return [(lines[0] ?? "").slice(0, MAX_CHARS)];
  return lines.slice(0, end < 0 ? lines.length : end);
}

export const quoteOf = (lines: readonly string[]): string =>
  firstLines(lines).join("\n").replaceAll("\r", "");

/** A side's lines in a patch, by number, and whether the patch adds or removes each. */
export function linesOn(side: DiffSide, hunks: readonly Hunk[]) {
  const own = side === "new" ? "+" : "-";
  const lines = new Map<number, { text: string; changed: boolean }>();
  for (const h of hunks) {
    let at = side === "new" ? firstOf(h.newStart, h.newLines) : firstOf(h.oldStart, h.oldLines);
    for (const l of h.lines) {
      if (l.t === " " || l.t === own) lines.set(at++, { text: l.s, changed: l.t === own });
    }
  }
  return lines;
}

/** With no lines on a side, Git gives the number of the line before (`-U0`). */
const firstOf = (start: number, lines: number) => (lines === 0 ? start + 1 : start);

/**
 * Follows lines of the attempt's files (`new`) through the patch since. Null: they're gone.
 * A line that only holds punctuation (`}`, a blank one) says nothing about where the rest went, so
 * it never counts by itself. Git pairs a bracket with any other like it, even hundreds of lines
 * further down, so next to a line that does count, the nearest one like it is meant.
 */
export function followNew(a: Anchor, since: readonly Hunk[]): Place | null {
  const { to, added } = walk(since);
  const text = (line: number) => a.lines[line - a.startLine];
  const plain = !a.lines.some(wordy);
  const kept = numbersOf(a).flatMap((line) => {
    const now = to(line);
    return now === null ? [] : [{ line, now }];
  });
  const telling = kept.filter(({ line }) => plain || wordy(text(line) ?? "x"));
  const [first, last] = [telling[0], telling.at(-1)];
  if (!first || !last) return movedBlock(a, added);
  const outward = (from: { line: number; now: number }, step: 1 | -1) => {
    let { now } = from;
    for (let line = from.line + step; text(line) !== undefined; line += step) {
      const paired = to(line);
      if (paired === null) continue;
      do now += step;
      while (now !== paired && added.get(now) !== text(line));
    }
    return now;
  };
  const texts = new Map(kept.map(({ line, now }) => [now, text(line)]));
  return placed(outward(first, -1), outward(last, 1), (n) => added.get(n) ?? texts.get(n));
}

/** Follows removed lines (`old`): still there while the attempt's diff (`diff`) removes them. */
export function followOld(a: Anchor, diff: readonly Hunk[]): Place | null {
  const lines = linesOn("old", diff);
  const plain = !a.lines.some(wordy);
  const still = numbersOf(a)
    .filter((n) => lines.get(n)?.changed)
    .filter((n) => plain || wordy(lines.get(n)?.text ?? ""));
  const [start, end] = [still[0], still.at(-1)];
  if (start === undefined || end === undefined) return null;
  return placed(start, end, (n) => lines.get(n)?.text);
}

const numbersOf = (a: Anchor) =>
  Array.from({ length: a.endLine - a.startLine + 1 }, (_, i) => a.startLine + i);

function placed(start: number, end: number, textOf: (line: number) => string | undefined): Place {
  const lines: string[] = [];
  for (let n = start; n <= end && lines.length < MAX_LINES; n++) {
    const text = textOf(n);
    if (text === undefined) break;
    lines.push(text);
  }
  return { startLine: start, endLine: end, quote: quoteOf(lines) };
}

/**
 * The whole block, cut out and put in elsewhere in the file or indented differently: Git shows that
 * as lines removed and added. It counts only when it's there once and has enough to it.
 */
function movedBlock(a: Anchor, added: ReadonlyMap<number, string>): Place | null {
  const count = a.endLine - a.startLine + 1;
  if (a.lines.length !== count || letters(a.lines) < MOVED_MIN) return null;
  const want = a.lines.map((s) => s.trim());
  const found = [...added.keys()].filter((n) =>
    want.every((text, i) => added.get(n + i)?.trim() === text),
  );
  const [start] = found;
  if (start === undefined || found.length > 1) return null;
  return placed(start, start + count - 1, (n) => added.get(n));
}

/** Where each old line is after the patch (null: removed), and the lines it adds. */
function walk(hunks: readonly Hunk[]) {
  const removed = new Set<number>();
  const added = new Map<number, string>();
  /** From this old line on, everything is `by` lines further down. */
  const shifts: { from: number; by: number }[] = [];
  for (const h of hunks) {
    let o = firstOf(h.oldStart, h.oldLines);
    let n = firstOf(h.newStart, h.newLines);
    for (const l of h.lines) {
      if (l.t === " ") {
        o++;
        n++;
        continue;
      }
      if (l.t === "-") removed.add(o++);
      else added.set(n++, l.s);
      shifts.push({ from: o, by: n - o });
    }
  }
  const to = (line: number): number | null => {
    if (removed.has(line)) return null;
    return line + (shifts.findLast((s) => s.from <= line)?.by ?? 0);
  };
  return { to, added };
}
