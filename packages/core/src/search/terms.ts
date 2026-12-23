// What was typed, as the index and the snippet understand it. FTS5 has a query language of its own
// (`AND`, `*`, `^`, column names), and what's typed never reaches it as that: each word goes in as a
// quoted string, which the index cuts up the same way it cut up the messages.

export interface Term {
  /** Folded words, one after the other: more than one for a phrase or `foo_bar`. */
  words: string[];
  /** The last word may go on: "rout" finds "router". */
  open: boolean;
}

export interface Typed {
  terms: Term[];
  /** For `MATCH`: the messages with all these words. The index doesn't know which are side by side. */
  match: string;
}

/** As the index's `unicode61` tokenizer sees a word: letters, digits and the marks on them. */
const WORD = /[\p{L}\p{N}\p{Co}\p{M}]+/gu;

/** Without case or accents, as the index keeps it. */
const fold = (word: string): string =>
  (/^\w+$/.test(word) ? word : word.normalize("NFD").replace(/\p{M}/gu, "")).toLowerCase();

interface Word {
  start: number;
  end: number;
  folded: string;
}

export interface Mark {
  start: number;
  end: number;
  /** Not just the start of a longer word. */
  whole: boolean;
}

export function wordsOf(text: string): Word[] {
  const out: Word[] = [];
  for (const m of text.matchAll(WORD)) {
    const folded = fold(m[0]);
    if (folded) out.push({ start: m.index, end: m.index + m[0].length, folded });
  }
  return out;
}

/** Null when there's too little to search for: nothing, only signs, or one letter of a word. */
export function readQuery(query: string): Typed | null {
  const terms: Term[] = [];
  const match: string[] = [];
  // In quotes (the last one may still be open), or up to the next space or quote.
  for (const m of query.matchAll(/"([^"]*)("?)|[^\s"]+/g)) {
    const [whole, quoted, closed] = m;
    const text = quoted ?? whole;
    const words = wordsOf(text).map((w) => w.folded);
    if (words.length === 0) continue;
    const open = quoted === undefined || !closed;
    terms.push({ words, open });
    for (const [i, w] of words.entries())
      match.push(`"${w}"${open && i === words.length - 1 ? "*" : ""}`);
  }
  const letters = terms.flatMap((t) => t.words).join("");
  // One letter starts thousands of words, but can be a whole one in Chinese or Japanese.
  if (
    letters.length === 0 ||
    /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\d]$/u.test(letters)
  )
    return null;
  return { terms, match: match.join(" AND ") };
}

/** Where a term is in a text's words, as marks on the text. */
export function marksOf(words: readonly Word[], term: Term): Mark[] {
  const out: Mark[] = [];
  const last = term.words.length - 1;
  words.forEach((first, at) => {
    for (let k = 0; k <= last; k++) {
      const have = words[at + k]?.folded;
      const want = term.words[k] as string;
      if (!have || !(k === last && term.open ? have.startsWith(want) : have === want)) return;
    }
    const end = words[at + last] as Word;
    // Only the letters typed; the whole word where folding changed its length.
    const same = end.end - end.start === end.folded.length;
    const typed = (term.words[last] as string).length;
    const whole = end.folded.length === typed;
    out.push({ start: first.start, end: same ? end.start + typed : end.end, whole });
  });
  return out;
}
