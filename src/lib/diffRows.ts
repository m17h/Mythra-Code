import { highlightDiffLines, languageForPath, type SyntaxLanguage, type SyntaxToken } from "./syntaxHighlight";

/**
 * What one line of a unified diff is, and which old/new line numbers it
 * carries. The gutter shows these numbers; nothing is relocated or guessed —
 * a line outside a hunk simply has none.
 */
export interface DiffRowInfo {
  kind: "add" | "del" | "context" | "hunk" | "header" | "note";
  oldLine?: number;
  newLine?: number;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Numbers every line of a unified diff (one file or several). */
export function numberDiffLines(lines: string[]): DiffRowInfo[] {
  let inHunk = false;
  let oldNext = 0;
  let newNext = 0;
  return lines.map((line): DiffRowInfo => {
    if (line.startsWith("diff --git ")) { inHunk = false; return { kind: "header" }; }
    if (line.startsWith("@@")) {
      const match = HUNK.exec(line);
      // A synthetic header ("@@ new file · 3 lines @@") starts a new file at line 1.
      oldNext = match ? Number(match[1]) : 0;
      newNext = match ? Number(match[2]) : 1;
      inHunk = true;
      return { kind: "hunk" };
    }
    if (!inHunk) return { kind: "header" };
    if (line.startsWith("\\")) return { kind: "note" };
    if (line.startsWith("+")) return { kind: "add", newLine: newNext++ };
    if (line.startsWith("-")) return { kind: "del", oldLine: oldNext++ };
    return { kind: "context", oldLine: oldNext++, newLine: newNext++ };
  });
}

/** Widest line number in the gutter, so both columns keep one width. */
export function gutterDigits(rows: DiffRowInfo[]): number {
  let widest = 1;
  for (const row of rows) widest = Math.max(widest, row.oldLine ?? 0, row.newLine ?? 0);
  return Math.max(2, String(widest).length);
}

/** The file a `diff --git` / `+++` header names, if any. */
function headerPath(line: string): string | null {
  const plus = /^\+\+\+ (?:b\/)?(.+)$/.exec(line);
  if (plus && plus[1] !== "/dev/null") return plus[1];
  const git = /^diff --git a\/.+ b\/(.+)$/.exec(line);
  return git ? git[1] : null;
}

/**
 * Syntax tokens for the code of each diff line, `null` for lines that are not
 * code. A diff holding several files switches language at each file header;
 * `path` names the file when the text has no header of its own.
 */
export function highlightDiff(lines: string[], path?: string | null): Array<SyntaxToken[] | null> {
  const result: Array<SyntaxToken[] | null> = new Array(lines.length).fill(null);
  let start = 0;
  let language: SyntaxLanguage | null = languageForPath(path);
  const flush = (end: number) => {
    if (end <= start) return;
    const segment = highlightDiffLines(lines.slice(start, end), language);
    for (let index = 0; index < segment.length; index += 1) result[start + index] = segment[index];
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith("diff --git ")) {
      flush(index);
      start = index;
      language = languageForPath(headerPath(line)) ?? languageForPath(path);
    } else if (line.startsWith("+++ ") && !line.startsWith("+++ /dev/null")) {
      language = languageForPath(headerPath(line)) ?? language;
    }
  }
  flush(lines.length);
  return result;
}

/** A changed stretch of one line's code (offsets exclude the +/− sign). */
export interface WordSpan { start: number; end: number }

/** Lines longer than this are not compared word by word. */
export const INTRALINE_MAX_CHARS = 400;
/** A removed or added run longer than this is a rewrite, not an edit: no word marks. */
export const INTRALINE_MAX_RUN = 50;
/** Above this many token pairs only the common start and end are trimmed. */
const LCS_BUDGET = 10_000;

const WORD = /[A-Za-z0-9_]+|\s+|[^A-Za-z0-9_\s]/g;

function tokenize(text: string): string[] {
  return text.match(WORD) ?? [];
}

/**
 * The changed stretches of an old and a new line, word by word: the common
 * start and end are trimmed, the middle is aligned on its longest common
 * token subsequence, and what is left on each side is marked. Null when the
 * lines barely share anything (marking every word would be noise) or are too
 * long to compare cheaply.
 */
export function diffWords(before: string, after: string): { del: WordSpan[]; add: WordSpan[] } | null {
  if (before === after || before.length > INTRALINE_MAX_CHARS || after.length > INTRALINE_MAX_CHARS) return null;
  const a = tokenize(before);
  const b = tokenize(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  // keepA[i] / keepB[j]: the middle token is shared by both lines.
  const keepA = new Array<boolean>(midA.length).fill(false);
  const keepB = new Array<boolean>(midB.length).fill(false);
  if (midA.length && midB.length && midA.length * midB.length <= LCS_BUDGET) {
    const width = midB.length + 1;
    const table = new Uint16Array((midA.length + 1) * width);
    for (let i = midA.length - 1; i >= 0; i -= 1) {
      for (let j = midB.length - 1; j >= 0; j -= 1) {
        table[i * width + j] = midA[i] === midB[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < midA.length && j < midB.length) {
      if (midA[i] === midB[j]) { keepA[i] = true; keepB[j] = true; i += 1; j += 1; }
      else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i += 1;
      else j += 1;
    }
  }
  const spans = (tokens: string[], keep: boolean[]): { spans: WordSpan[]; shared: number } => {
    const result: WordSpan[] = [];
    let offset = tokens.slice(0, head).reduce((sum, token) => sum + token.length, 0);
    let shared = offset;
    for (let index = 0; index < keep.length; index += 1) {
      const token = tokens[head + index];
      const end = offset + token.length;
      if (keep[index]) {
        // A lone space between two changed words joins them into one mark.
        const last = result[result.length - 1];
        const bridges = /^\s+$/.test(token) && last?.end === offset && index + 1 < keep.length && !keep[index + 1];
        if (bridges) last.end = end;
        else shared += token.length;
      } else {
        const last = result[result.length - 1];
        if (last && last.end === offset) last.end = end;
        else result.push({ start: offset, end });
      }
      offset = end;
    }
    for (let index = tokens.length - tail; index < tokens.length; index += 1) shared += tokens[index].length;
    return { spans: result, shared };
  };
  const del = spans(a, keepA);
  const add = spans(b, keepB);
  const longest = Math.max(before.length, after.length);
  // Less than 40% in common: the line was rewritten; the row tint says enough.
  if (longest === 0 || Math.min(del.shared, add.shared) / longest < 0.4) return null;
  if (!del.spans.length && !add.spans.length) return null;
  return { del: del.spans, add: add.spans };
}

/**
 * Word marks for every line of a diff, by line index. A run of removed lines
 * directly followed by a run of added lines is paired line by line (the
 * first removed with the first added, and so on); unpaired lines and runs
 * longer than INTRALINE_MAX_RUN get none. Only the first `limit` lines are
 * examined, so a long diff pays only for what is on screen.
 */
export function intralineMarks(lines: string[], rows: DiffRowInfo[], limit = lines.length): Array<WordSpan[] | null> {
  const result: Array<WordSpan[] | null> = new Array(Math.min(limit, lines.length)).fill(null);
  let index = 0;
  while (index < result.length) {
    if (rows[index]?.kind !== "del") { index += 1; continue; }
    const delStart = index;
    while (index < lines.length && rows[index]?.kind === "del") index += 1;
    const addStart = index;
    while (index < lines.length && rows[index]?.kind === "add") index += 1;
    const dels = addStart - delStart;
    const adds = index - addStart;
    if (!adds || dels > INTRALINE_MAX_RUN || adds > INTRALINE_MAX_RUN) continue;
    for (let pair = 0; pair < Math.min(dels, adds); pair += 1) {
      const delLine = delStart + pair;
      const addLine = addStart + pair;
      if (delLine >= result.length) break;
      const marks = diffWords(lines[delLine].slice(1), lines[addLine].slice(1));
      if (!marks) continue;
      if (marks.del.length) result[delLine] = marks.del;
      if (marks.add.length && addLine < result.length) result[addLine] = marks.add;
    }
  }
  return result;
}
