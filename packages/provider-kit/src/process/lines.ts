// Splits a byte stream into text lines without ever splitting a UTF-8 character. Chunks from a
// pipe end anywhere, including inside a multibyte character; decoding each chunk alone turns the
// halves into U+FFFD. The splitter works on bytes and decodes only whole lines, which is safe
// because 0x0A never occurs inside a UTF-8 sequence.
// quirk: CODEX-016

const LF = 0x0a;
const CR = 0x0d;
const DEFAULT_MAX_LINE_BYTES = 64 * 1024 * 1024;

export interface LineSplitterOptions {
  /**
   * A line longer than this is dropped (up to its newline) and reported through `onOverflow`, so
   * a runaway writer can't exhaust memory. Codex's Windows login line is large; keep this generous.
   */
  maxLineBytes?: number;
  onOverflow?: (droppedBytes: number) => void;
}

export class LineSplitter {
  // ignoreBOM keeps a BOM in the output, so only the stream's first one is dropped (below).
  readonly #decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
  readonly #max: number;
  readonly #onOverflow: ((n: number) => void) | undefined;
  #parts: Uint8Array[] = [];
  #pending = 0;
  #dropping = 0;
  #first = true;

  constructor(options: LineSplitterOptions = {}) {
    this.#max = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
    this.#onOverflow = options.onOverflow;
  }

  /** Feeds a chunk; returns the lines it completed, without their `\n` or `\r\n`. */
  push(chunk: Uint8Array | string): string[] {
    const bytes = typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
    const lines: string[] = [];
    let start = 0;
    for (let i = bytes.indexOf(LF); i !== -1; i = bytes.indexOf(LF, start)) {
      this.#append(bytes.subarray(start, i));
      const line = this.#takeLine();
      if (line !== null) lines.push(line);
      start = i + 1;
    }
    this.#append(bytes.subarray(start));
    return lines;
  }

  /** Flushes a final line that had no newline. */
  end(): string[] {
    if (this.#dropping > 0) {
      this.#onOverflow?.(this.#dropping);
      this.#dropping = 0;
      return [];
    }
    if (this.#pending === 0) return [];
    const line = this.#takeLine();
    return line === null || line === "" ? [] : [line];
  }

  #append(part: Uint8Array): void {
    if (part.length === 0) return;
    if (this.#dropping > 0 || this.#pending + part.length > this.#max) {
      this.#dropping += this.#pending + part.length;
      this.#parts = [];
      this.#pending = 0;
      return;
    }
    // Copy: the caller may reuse its buffer (Node streams do for some sources).
    this.#parts.push(part.slice());
    this.#pending += part.length;
  }

  #takeLine(): string | null {
    if (this.#dropping > 0) {
      this.#onOverflow?.(this.#dropping);
      this.#dropping = 0;
      return null;
    }
    let bytes: Uint8Array;
    if (this.#parts.length === 1) bytes = this.#parts[0] as Uint8Array;
    else {
      bytes = new Uint8Array(this.#pending);
      let at = 0;
      for (const p of this.#parts) {
        bytes.set(p, at);
        at += p.length;
      }
    }
    this.#parts = [];
    this.#pending = 0;
    if (bytes.length > 0 && bytes[bytes.length - 1] === CR) bytes = bytes.subarray(0, -1);
    let text = this.#decoder.decode(bytes);
    // A UTF-8 BOM opens some Windows tools' output; drop it once. quirk: PLATFORM-014
    if (this.#first) {
      this.#first = false;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    return text;
  }
}
