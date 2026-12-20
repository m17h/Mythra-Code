import { utf8Suffix } from "@mythra/client";

/**
 * The Run tab's log (primitives.md › Log and terminal): process output parsed into lines of styled
 * runs, fed incrementally from the client's output buffer.
 *
 * Output offsets count UTF-8 bytes. The log remembers the byte offset it has consumed (`end`), so
 * whatever the buffer looks like next (more appended, a fresh snapshot after a reconnect, a tail
 * trimmed at the front), it takes exactly the bytes after `end`: nothing is shown twice and nothing
 * between is lost. Only a real gap (the buffer starts after `end`) starts the log over from the
 * buffer, marked as cut.
 *
 * Run output comes from a pipe, not a pty, so programs mostly print lines. Colours (SGR) are kept;
 * a lone carriage return rewrites the line (progress bars); other escape sequences are dropped.
 */
export interface Run {
  text: string;
  /** Space-separated style keys ("red b"); empty for plain text. */
  style: string;
}

export interface LogLine {
  /** Stable for the line's life: the virtual list's key. */
  id: number;
  runs: Run[];
  /** The runs' text joined: what links are found in and what's copied. */
  text: string;
}

export interface OutputSlice {
  tail: string;
  tailOffset: number;
  endOffset: number;
}

/** Older lines leave first past this many; the spill file still has them. */
export const MAX_LINES = 20_000;

const COLORS = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;
// biome-ignore lint/suspicious/noControlCharactersInRegex: finding control characters is the point
const SPECIAL = /[\x00-\x08\x0b-\x1f\x7f\x9b\x9d]/g; // everything but \t and \n needs a look
const MAX_ESCAPE = 256;

interface Style {
  fg: string | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
}

const PLAIN: Style = { fg: null, bold: false, dim: false, italic: false, underline: false };

function styleKey(s: Style): string {
  const keys: string[] = [];
  if (s.fg) keys.push(s.fg);
  if (s.bold) keys.push("b");
  if (s.dim) keys.push("dim");
  if (s.italic) keys.push("i");
  if (s.underline) keys.push("u");
  return keys.join(" ");
}

function applySgr(style: Style, params: string): Style {
  const codes = params === "" ? [0] : params.split(/[;:]/).map((p) => (p === "" ? 0 : Number(p)));
  let s = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i] as number;
    if (c === 0) s = { ...PLAIN };
    else if (c === 1) s.bold = true;
    else if (c === 2) s.dim = true;
    else if (c === 3) s.italic = true;
    else if (c === 4) s.underline = true;
    else if (c === 22) {
      s.bold = false;
      s.dim = false;
    } else if (c === 23) s.italic = false;
    else if (c === 24) s.underline = false;
    else if (c >= 30 && c <= 37) s.fg = COLORS[c - 30] ?? null;
    else if (c >= 90 && c <= 97) s.fg = COLORS[c - 90] ?? null;
    else if (c === 39) s.fg = null;
    else if (c === 38 || c === 48) {
      // 256-colour and true-colour: the theme has no tokens for them, so they read as plain text.
      i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0;
    }
  }
  return s;
}

/** Index just past the escape sequence at `i`, -1 when the input cuts it off. */
function escapeEnd(raw: string, i: number): number {
  const c = raw.charCodeAt(i);
  let j: number;
  if (c === 0x9b) j = i + 1;
  else if (c === 0x9d) return stringEnd(raw, i + 1);
  else {
    if (i + 1 >= raw.length) return -1;
    const next = raw[i + 1];
    if (next === "[") j = i + 2;
    else if (next === "]" || next === "P" || next === "X" || next === "^" || next === "_") {
      return stringEnd(raw, i + 2);
    } else {
      let k = i + 1;
      while (k < raw.length && raw.charCodeAt(k) >= 0x20 && raw.charCodeAt(k) <= 0x2f) k++;
      return k < raw.length ? k + 1 : -1;
    }
  }
  for (; j < raw.length; j++) {
    const b = raw.charCodeAt(j);
    if (b >= 0x40 && b <= 0x7e) return j + 1;
    if (b < 0x20 || b > 0x3f) return j; // malformed: it ends here
  }
  return -1;
}

function stringEnd(raw: string, i: number): number {
  for (let j = i; j < raw.length; j++) {
    const c = raw.charCodeAt(j);
    if (c === 0x07 || c === 0x9c) return j + 1;
    if (c === 0x1b) {
      if (j + 1 >= raw.length) return -1;
      if (raw[j + 1] === "\\") return j + 2;
    }
  }
  return -1;
}

export class OutputLog {
  lines: LogLine[] = [];
  /** The byte offset just after what has been read. */
  end = 0;
  /** Output before the first line isn't shown (it came before the retained tail). */
  cut = false;
  /** Bumped on every change, for React. */
  version = 0;

  #nextId = 1;
  /** The last entry of `lines` is the line still being written. */
  #open = false;
  #style: Style = { ...PLAIN };
  #runs: Run[] = [];
  /** A lone `\r` was read: the next text rewrites the line, unless `\n` follows. */
  #returned = false;
  /** An escape sequence cut off at the end of the last chunk. */
  #carry = "";
  #started = false;

  /** Takes whatever the buffer holds past `end`. Returns whether anything changed. */
  sync(buf: OutputSlice): boolean {
    if (this.#started && buf.endOffset === this.end) return false;
    if (this.#started && buf.tailOffset <= this.end && buf.endOffset > this.end) {
      this.#feed(utf8Suffix(buf.tail, buf.endOffset - this.end));
    } else if (!this.#started || buf.endOffset !== this.end) {
      // First read, or a gap after `end` (or a different stream): start from the buffer.
      this.#reset();
      this.cut = buf.tailOffset > 0;
      this.#feed(buf.tail);
    }
    this.#started = true;
    this.end = buf.endOffset;
    this.version++;
    return true;
  }

  /** Clear output: the lines go, the position stays, so later output carries on. */
  clear(): void {
    this.lines = [];
    this.#runs = [];
    this.#open = false;
    this.cut = false;
    this.version++;
  }

  #reset(): void {
    this.lines = [];
    this.#runs = [];
    this.#style = { ...PLAIN };
    this.#returned = false;
    this.#carry = "";
    this.#open = false;
  }

  #text(text: string): void {
    if (!text) return;
    if (this.#returned) {
      this.#runs = [];
      this.#returned = false;
    }
    const style = styleKey(this.#style);
    const last = this.#runs.at(-1);
    if (last && last.style === style) last.text += text;
    else this.#runs.push({ text, style });
    this.#touchCurrent();
  }

  /** The line being written is always the last entry of `lines`, replaced as it grows. */
  #touchCurrent(): void {
    const runs = this.#runs.map((r) => ({ ...r }));
    const line: LogLine = {
      id: this.#currentId(),
      runs,
      text: runs.map((r) => r.text).join(""),
    };
    if (this.#open) this.lines[this.lines.length - 1] = line;
    else {
      this.lines.push(line);
      this.#open = true;
      if (this.lines.length > MAX_LINES) {
        this.lines.splice(0, this.lines.length - MAX_LINES);
        this.cut = true;
      }
    }
  }

  #currentId(): number {
    if (this.#open) return (this.lines.at(-1) as LogLine).id;
    return this.#nextId++;
  }

  #newline(): void {
    if (!this.#open) this.#touchCurrent(); // an empty line still counts
    this.#open = false;
    this.#runs = [];
    this.#returned = false;
  }

  #feed(chunk: string): void {
    const raw = this.#carry + chunk;
    this.#carry = "";
    let i = 0;
    while (i < raw.length) {
      SPECIAL.lastIndex = i;
      const m = SPECIAL.exec(raw);
      const plainEnd = m ? m.index : raw.length;
      // Text up to the next control character, split on newlines.
      if (plainEnd > i) {
        const parts = raw.slice(i, plainEnd).split("\n");
        parts.forEach((p, k) => {
          if (k > 0) this.#newline();
          this.#text(p);
        });
        i = plainEnd;
        continue;
      }
      const c = raw.charCodeAt(i);
      if (c === 0x0d) {
        if (i + 1 >= raw.length) {
          this.#returned = true; // maybe \r\n split across chunks: decided by what comes next
        } else if (raw[i + 1] !== "\n") this.#returned = true;
        i++;
      } else if (c === 0x1b || c === 0x9b || c === 0x9d) {
        const end = escapeEnd(raw, i);
        if (end < 0) {
          if (raw.length - i <= MAX_ESCAPE) this.#carry = raw.slice(i);
          return;
        }
        const seq = raw.slice(i, end);
        // biome-ignore lint/suspicious/noControlCharactersInRegex: an SGR sequence starts with ESC or CSI
        const sgr = /^(?:\x1b\[|\x9b)([\d;:]*)m$/.exec(seq);
        if (sgr) this.#style = applySgr(this.#style, sgr[1] ?? "");
        i = end;
      } else if (c === 0x08) {
        // Backspace: take back one character of the line.
        const last = this.#runs.at(-1);
        if (last?.text) {
          last.text = last.text.slice(0, -1);
          this.#touchCurrent();
        }
        i++;
      } else i++; // BEL and other controls show nothing
    }
  }
}

/** Each output's log, kept while the window lives, so reopening the drawer shows it at once. */
const logs = new Map<string, OutputLog>();
const KEEP = 24;

export function logFor(outputId: string): OutputLog {
  let log = logs.get(outputId);
  if (log) {
    logs.delete(outputId);
    logs.set(outputId, log); // most recently used last
    return log;
  }
  log = new OutputLog();
  logs.set(outputId, log);
  for (const old of logs.keys()) {
    if (logs.size <= KEEP) break;
    logs.delete(old);
  }
  return log;
}
