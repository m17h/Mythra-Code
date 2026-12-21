// @ file mentions (decisions/0010, M3.29). A mention is `@path` in the message text, or `@"path"`
// when the path has whitespace: `/`-separated and relative to the folder the thread works in. The
// text is the whole record. Claude Code reads a mentioned file into the turn (CLAUDE-075); Codex
// gets the path and opens the file itself (CODEX-061).

/** The mention for a file: quoted when its path has whitespace, so it stays one token. */
export function mentionFor(path: string): string {
  return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

/** The mention being typed at the caret. */
export interface Typing {
  /** Where its `@` is. */
  start: number;
  /** Where it ends: the next whitespace, or the end of the text. */
  end: number;
  /** What was typed after the `@`, up to the caret. */
  query: string;
}

const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);

/**
 * The mention being typed at `caret`, or null. It starts with an `@` at the start of the text or
 * after whitespace, so an email address never opens the picker, and has no whitespace up to the
 * caret. A quoted mention is already finished.
 */
export function typingAt(text: string, caret: number): Typing | null {
  let at = caret;
  while (at > 0 && text[at - 1] !== "@") {
    if (isSpace(text[at - 1])) return null;
    at--;
  }
  if (at === 0) return null;
  const start = at - 1;
  if (start > 0 && !isSpace(text[start - 1])) return null;
  const query = text.slice(at, caret);
  if (query.startsWith('"')) return null;
  let end = caret;
  while (end < text.length && !isSpace(text[end])) end++;
  return { start, end, query };
}

/** The text with the mention being typed replaced by `path`'s, then a space; and where the caret goes. */
export function insertMention(
  text: string,
  typing: Typing,
  path: string,
): { text: string; caret: number } {
  const after = text.slice(typing.end);
  const gap = after.startsWith(" ") ? "" : " ";
  const before = `${text.slice(0, typing.start)}${mentionFor(path)}${gap}`;
  return { text: before + after, caret: before.length + (gap ? 0 : 1) };
}

// What may follow a mention: a sentence goes on after it.
const AFTER = /[\s.,;:!?)\]}'"]/;

/**
 * Where the mentions picked in this box are in `text`, in order and never overlapping: each one at
 * the start or after whitespace, and followed by the end, whitespace or punctuation. Only picked
 * ones count; a word that starts with `@` is just text.
 */
export function mentionRanges(text: string, picked: Iterable<string>): [number, number][] {
  const found: [number, number][] = [];
  for (const token of picked) {
    for (let at = text.indexOf(token); at >= 0; at = text.indexOf(token, at + 1)) {
      const end = at + token.length;
      if (
        (at === 0 || isSpace(text[at - 1])) &&
        (end === text.length || AFTER.test(text[end] ?? ""))
      )
        found.push([at, end]);
    }
  }
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const ranges: [number, number][] = [];
  for (const r of found) if (r[0] >= (ranges.at(-1)?.[1] ?? 0)) ranges.push(r);
  return ranges;
}
