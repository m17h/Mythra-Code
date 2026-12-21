// Short hashes that name versions: of a plan file, of what an item says.
import { createHash } from "node:crypto";

/** The first `length` hex digits of the text's SHA-256. */
export function hash(text: string, length: number): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, length);
}

export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * What an item's lines say: the same after re-wrapping, re-indenting, renumbering a list or ticking
 * any box in it, different after any change to the words.
 */
export function digestOf(lines: readonly string[]): string {
  const said = lines.map((l) =>
    l
      .trim()
      .replace(/^(?:[-*+]|\d{1,9}[.)])[ \t]+/, "- ")
      .replace(/^- \[[xX]\]/, "- [ ]"),
  );
  return hash(oneLine(said.join(" ")), 16);
}
