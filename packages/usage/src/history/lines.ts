// Splits a log into lines and hands on only the ones that can count. It works on bytes: decoding
// and parsing every line of 20 GB of logs costs far more than finding the few that hold usage, and
// one Codex line can be larger than a string may be.
//
// Worker-loadable: Node built-ins and relative imports only.

/** Longer lines are dropped (and counted if a marker was seen in them); usage lines are small. */
export const MAX_LINE_BYTES = 32 * 1024 * 1024;
const NEWLINE = 10;

export interface SplitterOptions {
  /** A line is handed on only when it contains these. */
  readonly markers: readonly string[];
  /** `all`: every marker must be in the line; `any`: one is enough. */
  readonly match: "all" | "any";
  readonly maxLine?: number;
}

export class LineSplitter {
  readonly #markers: Buffer[];
  readonly #all: boolean;
  readonly #max: number;
  readonly #onLine: (line: Buffer) => void;
  /** The start of a line that hasn't ended yet, in copied pieces (the reader reuses its buffer). */
  #carry: Buffer[] = [];
  /** Bytes of that line so far, including any dropped once it grew too long. */
  #pending = 0;
  #dropping = false;
  #droppedMarker = false;
  /** Bytes through the end of the last complete line: where a later scan resumes. */
  consumed = 0;
  /** Lines too long to read that contained a marker. */
  oversized = 0;

  constructor(options: SplitterOptions, onLine: (line: Buffer) => void) {
    this.#markers = options.markers.map((m) => Buffer.from(m));
    this.#all = options.match === "all";
    this.#max = options.maxLine ?? MAX_LINE_BYTES;
    this.#onLine = onLine;
  }

  push(chunk: Buffer): void {
    let from = 0;
    if (this.#pending > 0) {
      const nl = chunk.indexOf(NEWLINE);
      if (nl === -1) {
        this.#keep(chunk);
        return;
      }
      this.#keep(chunk.subarray(0, nl));
      this.#endCarried();
      from = nl + 1;
    }
    const last = chunk.lastIndexOf(NEWLINE);
    if (last >= from) {
      this.#scan(chunk, from, last);
      this.consumed += last + 1 - from;
      from = last + 1;
    }
    if (from < chunk.length) this.#keep(chunk.subarray(from));
  }

  /** True when the line in `buf[s, e)` holds the markers it needs. */
  #matches(buf: Buffer, s: number, e: number): boolean {
    const line = buf.subarray(s, e);
    return this.#all
      ? this.#markers.every((m) => line.indexOf(m) !== -1)
      : this.#markers.some((m) => line.indexOf(m) !== -1);
  }

  /** Complete lines in `chunk[from, last]`, where `chunk[last]` is a newline. */
  #scan(chunk: Buffer, from: number, last: number): void {
    const starts = this.#all ? this.#markers.slice(0, 1) : this.#markers;
    const found: [number, number][] = [];
    for (const marker of starts) {
      let pos = from;
      for (;;) {
        const i = chunk.indexOf(marker, pos);
        if (i === -1 || i >= last) break;
        const s = Math.max(from, chunk.lastIndexOf(NEWLINE, i) + 1);
        const e = chunk.indexOf(NEWLINE, i);
        found.push([s, e]);
        pos = e + 1;
      }
    }
    if (starts.length > 1) found.sort((a, b) => a[0] - b[0]);
    let previous = -1;
    for (const [s, e] of found) {
      if (s === previous) continue; // two markers in one line
      previous = s;
      if (!this.#all || this.#matches(chunk, s, e)) this.#onLine(chunk.subarray(s, e));
    }
  }

  #keep(piece: Buffer): void {
    this.#pending += piece.length;
    if (!this.#dropping && this.#pending > this.#max) {
      this.#dropping = true;
      this.#droppedMarker = this.#carry.some((c) => this.#matches(c, 0, c.length));
      this.#carry = [];
    }
    if (this.#dropping) {
      this.#droppedMarker ||= this.#matches(piece, 0, piece.length);
      return;
    }
    if (piece.length > 0) this.#carry.push(Buffer.from(piece));
  }

  #endCarried(): void {
    this.consumed += this.#pending + 1;
    if (this.#dropping) {
      if (this.#droppedMarker) this.oversized++;
    } else {
      const line = this.#carry.length === 1 ? this.#carry[0] : Buffer.concat(this.#carry);
      if (line && this.#matches(line, 0, line.length)) this.#onLine(line);
    }
    this.#carry = [];
    this.#pending = 0;
    this.#dropping = false;
    this.#droppedMarker = false;
  }
}
