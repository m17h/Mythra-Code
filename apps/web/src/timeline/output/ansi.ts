// Terminal output as styled lines: SGR colours and weight kept (mapped to the --ansi-* tokens),
// every other escape sequence and control character dropped, and a bare carriage return rewrites
// its line the way a terminal's progress bar does.

export type AnsiColor = "red" | "green" | "yellow" | "blue" | "magenta" | "cyan";

export interface Segment {
  text: string;
  color?: AnsiColor;
  bold?: boolean;
  dim?: boolean;
}

const COLORS: (AnsiColor | null)[] = [
  null,
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  null,
];

interface Style {
  color?: AnsiColor | undefined;
  bold?: boolean;
  dim?: boolean;
}

function applySgr(style: Style, params: string): Style {
  const codes = params === "" ? [0] : params.split(/[;:]/).map((p) => Number(p) || 0);
  let s = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i] as number;
    if (c === 0) s = {};
    else if (c === 1) s.bold = true;
    else if (c === 2) s.dim = true;
    else if (c === 22) s = { ...s, bold: false, dim: false };
    else if (c === 39) s.color = undefined;
    else if (c >= 30 && c <= 37) s.color = COLORS[c - 30] ?? undefined;
    else if (c >= 90 && c <= 97) s.color = COLORS[c - 90] ?? undefined;
    else if (c === 38 || c === 48) i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0;
  }
  return s;
}

/** Lines of styled segments. A trailing newline doesn't make an empty last line. */
export function parseAnsi(raw: string): Segment[][] {
  const lines: Segment[][] = [];
  let line: Segment[] = [];
  let style: Style = {};
  let text = "";
  const flush = () => {
    if (!text) return;
    const seg: Segment = { text };
    if (style.color) seg.color = style.color;
    if (style.bold) seg.bold = true;
    if (style.dim) seg.dim = true;
    line.push(seg);
    text = "";
  };
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] as string;
    const code = ch.charCodeAt(0);
    if (ch === "\x1b") {
      const next = raw[i + 1];
      if (next === "[") {
        let j = i + 2;
        while (j < raw.length && /[0-9;:?<=>]/.test(raw[j] as string)) j++;
        while (j < raw.length && /[ -/]/.test(raw[j] as string)) j++;
        if (raw[j] === "m") {
          flush();
          style = applySgr(style, raw.slice(i + 2, j));
        }
        i = j;
      } else if (next === "]" || next === "P" || next === "_" || next === "^" || next === "X") {
        // String sequences (titles, hyperlinks): skip to BEL or ESC \.
        let j = i + 2;
        while (j < raw.length && raw[j] !== "\x07" && !(raw[j] === "\x1b" && raw[j + 1] === "\\"))
          j++;
        i = raw[j] === "\x1b" ? j + 1 : j;
      } else i++;
      continue;
    }
    if (ch === "\n") {
      flush();
      lines.push(line);
      line = [];
      continue;
    }
    if (ch === "\r") {
      if (raw[i + 1] === "\n") continue;
      text = "";
      line = []; // the next text overwrites this line
      continue;
    }
    if (ch === "\t" || code >= 0x20) text += ch;
  }
  flush();
  if (line.length) lines.push(line);
  return lines;
}
