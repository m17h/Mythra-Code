// Strip terminal escape sequences while remembering where each visible character came from.

export interface StrippedText {
  /** The text a reader sees: escape sequences and other control characters removed. */
  visible: string;
  /** `map[i]` is the raw index of `visible[i]`. */
  map: number[];
  /** Raw index where an escape sequence starts that the input cut off, if any. */
  incompleteAt: number | null;
}

const ESC = 0x1b;
const BEL = 0x07;
const C1_CSI = 0x9b;
const C1_OSC = 0x9d;

/** Index just past a string-type sequence (OSC, DCS, ...) starting its body at `i`, or -1. */
function endOfString(raw: string, i: number, belEnds: boolean): number {
  for (let j = i; j < raw.length; j++) {
    const c = raw.charCodeAt(j);
    if (belEnds && c === BEL) return j + 1;
    if (c === 0x9c) return j + 1; // C1 ST
    if (c === ESC) {
      if (j + 1 >= raw.length) return -1;
      if (raw[j + 1] === "\\") return j + 2;
    }
  }
  return -1;
}

/** Index just past a CSI whose parameters start at `i`, or -1. */
function endOfCsi(raw: string, i: number): number {
  for (let j = i; j < raw.length; j++) {
    const c = raw.charCodeAt(j);
    if (c >= 0x40 && c <= 0x7e) return j + 1; // final byte
    // Not a parameter or intermediate byte (0x20-0x3F): a malformed sequence ends here.
    if (c < 0x20 || c > 0x3f) return j;
  }
  return -1;
}

/** Index just past the escape sequence at `i` (raw[i] is ESC or a C1 introducer), or -1. */
export function endOfEscape(raw: string, i: number): number {
  const c = raw.charCodeAt(i);
  if (c === C1_CSI) return endOfCsi(raw, i + 1);
  if (c === C1_OSC) return endOfString(raw, i + 1, true);
  if (i + 1 >= raw.length) return -1;
  const next = raw[i + 1];
  switch (next) {
    case "[":
      return endOfCsi(raw, i + 2);
    case "]":
      return endOfString(raw, i + 2, true);
    case "P":
    case "X":
    case "^":
    case "_":
      return endOfString(raw, i + 2, false);
    default: {
      const n = raw.charCodeAt(i + 1);
      // ESC, intermediates (0x20-0x2F), then one final byte, e.g. `ESC ( B`.
      if (n >= 0x20 && n <= 0x2f) {
        let j = i + 1;
        while (j < raw.length && raw.charCodeAt(j) >= 0x20 && raw.charCodeAt(j) <= 0x2f) j++;
        return j < raw.length ? j + 1 : -1;
      }
      return i + 2;
    }
  }
}

export function stripAnsi(raw: string): StrippedText {
  let visible = "";
  const map: number[] = [];
  let i = 0;
  while (i < raw.length) {
    const c = raw.charCodeAt(i);
    if (c === ESC || c === C1_CSI || c === C1_OSC) {
      const end = endOfEscape(raw, i);
      if (end < 0) return { visible, map, incompleteAt: i };
      i = end;
      continue;
    }
    // Other control characters carry no text; tab, newline and CR stay as separators.
    if ((c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) || c === 0x7f) {
      i++;
      continue;
    }
    visible += raw[i];
    map.push(i);
    i++;
  }
  return { visible, map, incompleteAt: null };
}
