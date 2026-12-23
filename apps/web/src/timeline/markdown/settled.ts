// How much of a reply that's still being written to show: up to its last whole word. A word that
// arrives in pieces would otherwise start at the end of one line and hop to the next as it grows, and
// a table row or a code fence's opening line would be drawn as something else until it's complete.
// There's no timer in it, so nothing waits longer than the text itself does.

/** Longer than this without a space (an address, Chinese or Japanese) isn't worth waiting for. */
const LONGEST = 40;
/** Part of a tag or of a `**` at the end of text like that: the rest of it decides what it is. */
const HALF_MARK = /(?:<\/?[a-z]*>?|\*+)$/i;
/** A line that means something else until all of it is here: a table row, or a fence. */
const WHOLE_LINE = /^\s*(?:\||`{3}|~{3})/;

export function settled(text: string): string {
  const line = text.lastIndexOf("\n") + 1;
  if (WHOLE_LINE.test(text.slice(line))) return text.slice(0, line);
  const word = /\S*$/.exec(text.slice(-LONGEST - 1))?.[0].length ?? 0;
  return word > LONGEST ? text.replace(HALF_MARK, "") : text.slice(0, text.length - word);
}
