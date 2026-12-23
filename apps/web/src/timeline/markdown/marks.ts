// Where inline marks open and close: emphasis (`*`, `_`, `~~`) and the two HTML tags a reply may use,
// `<u>` for underline and `<mark>` for highlight. Those two exactly as written, without attributes:
// any other tag stays the text it is. Nothing inside a code span opens or closes a mark.

/** Underscores inside words (snake_case, größe_max) are never emphasis. */
export const WORD = /[\p{L}\p{N}_]/u;
/** With text right after it: "the <mark> tag" is about the tag. */
const TAG = /^<(u|mark)>(?=\S)/i;
/** What a phrase starts with, as far as one can tell before it closes: `**` + `/` may be a glob. */
const PHRASE = /[\p{L}\p{N}"'“‘([<`]/u;

export type MarkTag = "u" | "mark";

/** Index of the first character at or after `i` that isn't `c`. */
export function runEnd(s: string, i: number, c: string): number {
  let e = i;
  while (s[e] === c) e++;
  return e;
}

/** Index after the code span whose backticks start at `i`, or -1 when they never close. */
export function codeEnd(s: string, i: number): number {
  const inner = runEnd(s, i, "`");
  for (let j = s.indexOf("`", inner); j !== -1; ) {
    const e = runEnd(s, j, "`");
    if (e - j === inner - i) return e;
    j = s.indexOf("`", e);
  }
  return -1;
}

/** The next index worth looking at after `i`, past an escaped character or a code span. */
function step(s: string, i: number): number {
  if (s[i] === "\\") return i + 2;
  if (s[i] !== "`") return i + 1;
  const end = codeEnd(s, i);
  return end === -1 ? runEnd(s, i, "`") : end;
}

/** Index of the delimiter that closes the emphasis opened at `from`, or -1. */
export function closeDelim(s: string, delim: string, from: number): number {
  const c = delim[0] as string;
  const inner = from + delim.length;
  for (let i = inner; i < s.length; ) {
    if (s[i] !== c) {
      i = step(s, i);
      continue;
    }
    const e = runEnd(s, i, c);
    const n = e - i;
    const closes =
      i > inner &&
      !/\s/.test(s[i - 1] as string) &&
      !(c === "_" && WORD.test(s[e] ?? "")) &&
      // Two are the other kind's; three close both, the outer one last.
      (delim.length === 2 ? n >= 2 : n === 1 || n === 3);
    if (closes) return e - delim.length;
    i = e;
  }
  return -1;
}

/** The emphasis a run of `*` or `_` at `i` opens: how many of them it takes and where it closes. */
export function emphasisAt(s: string, i: number): { size: 1 | 2; end: number } | null {
  const c = s[i] as string;
  const after = runEnd(s, i, c);
  if (/^\s?$/.test(s[after] ?? "") || (c === "_" && WORD.test(s[i - 1] ?? ""))) return null;
  const run = after - i;
  // `src/*.ts and lib/*.ts`, `packages/*/src`: globs. Bold may start so: `**.env**`, `**/usage**`.
  if (c === "*" && run === 1 && /[./]/.test(s[after] ?? "")) return null;
  const two = run >= 2 ? closeDelim(s, c + c, i) : -1;
  const one = run === 1 || run === 3 ? closeDelim(s, c, i) : -1;
  // `***both***`, `***a** b*`, `***a* b**`: the one that closes last is around the other.
  if (one > two) return { size: 1, end: one };
  return two === -1 ? null : { size: 2, end: two };
}

/** How many `*` at `i` open a phrase that's still being written, or 0. */
export function opensPhrase(s: string, i: number): number {
  const after = runEnd(s, i, "*");
  const ok = after - i <= 3 && PHRASE.test(s[after] ?? "") && !WORD.test(s[i - 1] ?? "");
  return ok ? after - i : 0;
}

/** The `<u>` or `<mark>` at `i`: where its text starts and ends. `end` is -1 when it isn't closed. */
export function tagAt(
  s: string,
  i: number,
): { tag: MarkTag; from: number; end: number; next: number } | null {
  const tag = TAG.exec(s.slice(i, i + 7))?.[1]?.toLowerCase() as MarkTag | undefined;
  if (!tag) return null;
  const from = i + tag.length + 2;
  const close = `</${tag}>`;
  for (let j = from; j < s.length; j = step(s, j)) {
    if (s[j] !== "<" || s.slice(j, j + close.length).toLowerCase() !== close) continue;
    return j === from ? null : { tag, from, end: j, next: j + close.length };
  }
  return { tag, from, end: -1, next: s.length };
}
