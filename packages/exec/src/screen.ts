// What a terminal shows, worked out from what its program printed: enough of a screen to read text
// off a program that redraws itself. Characters, the cursor, erasing and scrolling count; colours,
// titles and modes don't. Every character takes one column, so what stands right of a wide one (an
// emoji, Chinese) in the same line can be off by one.
import { endOfEscape } from "./ansi.ts";

const ESC = 0x1b;
/** A sequence cut off by the end of a chunk is waited for, but never without end. */
const MAX_PENDING = 64 * 1024;

export class Screen {
  readonly #cols: number;
  readonly #rows: number;
  #cells: string[][];
  #row = 0;
  /** May stand one past the last column: the next character then starts a new line. */
  #col = 0;
  #saved = { row: 0, col: 0 };
  #pending = "";

  constructor(cols: number, rows: number) {
    this.#cols = cols;
    this.#rows = rows;
    this.#cells = Array.from({ length: rows }, () => []);
  }

  /** The screen's lines, top to bottom, without trailing spaces. */
  lines(): string[] {
    return this.#cells.map((r) =>
      Array.from(r, (c) => c ?? " ")
        .join("")
        .trimEnd(),
    );
  }

  write(data: string): void {
    const raw = this.#pending + data;
    this.#pending = "";
    let i = 0;
    while (i < raw.length) {
      const code = raw.charCodeAt(i);
      if (code === ESC) {
        const end = endOfEscape(raw, i);
        if (end < 0) {
          if (raw.length - i < MAX_PENDING) this.#pending = raw.slice(i);
          return;
        }
        this.#escape(raw.slice(i + 1, end));
        i = end;
      } else if (code < 0x20 || code === 0x7f) {
        this.#control(code);
        i++;
      } else {
        const char = String.fromCodePoint(raw.codePointAt(i) as number);
        this.#put(char);
        i += char.length;
      }
    }
  }

  #put(char: string): void {
    if (/\p{Mn}/u.test(char)) return;
    if (this.#col >= this.#cols) {
      this.#col = 0;
      this.#down();
    }
    this.#line()[this.#col++] = char;
  }

  #control(code: number): void {
    if (code === 0x0d) this.#col = 0;
    else if (code === 0x0a) this.#down();
    else if (code === 0x08) this.#col = Math.max(0, this.#col - 1);
    else if (code === 0x09) this.#move(this.#row, (Math.floor(this.#col / 8) + 1) * 8);
  }

  #down(): void {
    if (this.#row < this.#rows - 1) this.#row++;
    else this.#scroll(1);
  }

  #scroll(n: number): void {
    for (let k = 0; k < Math.min(n, this.#rows); k++) {
      this.#cells.shift();
      this.#cells.push([]);
    }
  }

  #line(): string[] {
    return this.#cells[this.#row] as string[];
  }

  #move(row: number, col: number): void {
    this.#row = Math.min(this.#rows - 1, Math.max(0, row));
    this.#col = Math.min(this.#cols - 1, Math.max(0, col));
  }

  #erase(row: number, from: number, to: number): void {
    const line = this.#cells[row] as string[];
    for (let c = from; c < Math.min(to, this.#cols); c++) line[c] = " ";
  }

  /** One whole sequence, without its ESC. */
  #escape(seq: string): void {
    if (seq === "7") this.#saved = { row: this.#row, col: this.#col };
    else if (seq === "8") this.#move(this.#saved.row, this.#saved.col);
    else if (seq === "M") this.#move(this.#row - 1, this.#col);
    const csi = /^\[([\d;]*)([@-~])$/.exec(seq);
    if (csi) this.#csi((csi[1] ?? "").split(";").map(Number), csi[2] as string);
  }

  #csi(params: number[], final: string): void {
    const mode = params[0] ?? 0;
    const n = Math.max(1, mode);
    const { rows, cols } = { rows: this.#rows, cols: this.#cols };
    switch (final) {
      case "A":
        this.#move(this.#row - n, this.#col);
        return;
      case "B":
        this.#move(this.#row + n, this.#col);
        return;
      case "C":
        this.#move(this.#row, this.#col + n);
        return;
      case "D":
        this.#move(this.#row, this.#col - n);
        return;
      case "E":
        this.#move(this.#row + n, 0);
        return;
      case "F":
        this.#move(this.#row - n, 0);
        return;
      case "G":
        this.#move(this.#row, n - 1);
        return;
      case "d":
        this.#move(n - 1, this.#col);
        return;
      case "H":
      case "f":
        this.#move(n - 1, Math.max(1, params[1] ?? 1) - 1);
        return;
      case "J":
        if (mode !== 1) this.#erase(this.#row, mode === 0 ? this.#col : 0, cols);
        else this.#erase(this.#row, 0, this.#col + 1);
        for (let r = 0; r < rows; r++) {
          const whole = mode === 0 ? r > this.#row : mode === 1 ? r < this.#row : true;
          if (whole) this.#erase(r, 0, cols);
        }
        return;
      case "K":
        this.#erase(this.#row, mode === 0 ? this.#col : 0, mode === 1 ? this.#col + 1 : cols);
        return;
      case "X":
        this.#erase(this.#row, this.#col, this.#col + n);
        return;
      case "P":
        this.#line().splice(this.#col, n);
        return;
      case "@":
        this.#line().splice(this.#col, 0, ...Array<string>(Math.min(n, cols)).fill(" "));
        this.#line().length = Math.min(this.#line().length, cols);
        return;
      case "L":
        for (let k = 0; k < Math.min(n, rows); k++) {
          this.#cells.splice(this.#row, 0, []);
          this.#cells.pop();
        }
        return;
      case "M":
        for (let k = 0; k < Math.min(n, rows); k++) {
          this.#cells.splice(this.#row, 1);
          this.#cells.push([]);
        }
        return;
      case "S":
        this.#scroll(n);
        return;
    }
  }
}
