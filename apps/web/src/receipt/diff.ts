// A file's diff as rows, and which of its lines a finding is on (protocol.md §5.4a). A finding is
// about one side: the attempt's own lines, or lines it removed. Pure, so it is tested alone.
import type { CallResult, EntityOf } from "@mythra/client";
import type { DiffSide } from "@mythra/protocol";

export type FileDiff = CallResult<"diff.file">;
type Line = FileDiff["hunks"][number]["lines"][number];
type Finding = EntityOf<"finding">;

export interface DiffRow {
  /** Which hunk it's in: lines between two hunks aren't shown, so a selection never crosses them. */
  hunk: number;
  t: Line["t"];
  text: string;
  /** Its number in the starting files; null when the attempt added it. */
  old: number | null;
  /** Its number in the attempt's files; null when the attempt removed it. */
  new: number | null;
}

/** Lines picked in a diff, as `findings.add` takes them. */
export interface Range {
  side: DiffSide;
  startLine: number;
  endLine: number;
}

type Place = Range | Pick<Finding, "side" | "startLine" | "endLine">;

export function rowsOf(hunks: FileDiff["hunks"]): DiffRow[] {
  return hunks.flatMap((h, hunk) => {
    let o = h.oldStart;
    let n = h.newStart;
    return h.lines.map((l) => ({
      hunk,
      t: l.t,
      text: l.s,
      old: l.t === "+" ? null : o++,
      new: l.t === "-" ? null : n++,
    }));
  });
}

/**
 * What picking from one row to another is about: the attempt's own lines among them, or, when it
 * removed every one, those. It stays in the hunk it started in.
 */
export function rangeOf(rows: readonly DiffRow[], from: number, to: number): Range | null {
  const picked = rows
    .slice(Math.min(from, to), Math.max(from, to) + 1)
    .filter((r) => r.hunk === rows[from]?.hunk);
  const side = picked.some((r) => r.new !== null) ? "new" : "old";
  const lines = picked.flatMap((r) => r[side] ?? []);
  const [startLine, endLine] = [lines[0], lines.at(-1)];
  return startLine && endLine ? { side, startLine, endLine } : null;
}

export function covers(row: DiffRow, p: Place): boolean {
  // An unchanged line has a number on both sides; only the lines it removed are the old side's.
  const n = p.side === "new" ? row.new : p.side === "old" && row.t === "-" ? row.old : null;
  return n !== null && n >= p.startLine && n <= p.endLine;
}

/** The row it's shown under, its last one; -1 when the diff doesn't show those lines. */
export const lastRowOf = (rows: readonly DiffRow[], p: Place): number =>
  rows.findLastIndex((row) => covers(row, p));

/** "line 6", "lines 6–8", "removed line 7". */
export function rangeWords({ side, startLine, endLine }: Place): string {
  const lines = startLine === endLine ? `line ${startLine}` : `lines ${startLine}–${endLine}`;
  return side === "old" ? `removed ${lines}` : lines;
}

/** The first row that changed: where the keyboard starts. */
export const firstChange = (rows: readonly DiffRow[]): number =>
  Math.max(
    0,
    rows.findIndex((r) => r.t !== " "),
  );

/**
 * Whether a finding belongs in a Receipt's diff. Its lines are only known in the Receipt it names,
 * and an outdated one has none left; both stay in the list under Findings.
 */
export const pinnedIn = (f: Finding, receiptId: string): boolean =>
  !f.resolvedAt && !f.outdated && (f.receiptId === undefined || f.receiptId === receiptId);

type FileEntry = EntityOf<"receipt">["files"][number];

/** One file that at least one of these attempts changed, and what each did to it. */
export interface FileRow {
  path: string;
  /** One per attempt; undefined: that one left the file alone. */
  entries: readonly (FileEntry | undefined)[];
}

/** Every file they changed, by path, as Git lists them. */
export function filesOf(receipts: readonly Pick<EntityOf<"receipt">, "files">[]): FileRow[] {
  const paths = new Set(receipts.flatMap((r) => r.files.map((f) => f.path)));
  return [...paths].sort().map((path) => ({
    path,
    entries: receipts.map((r) => r.files.find((f) => f.path === path)),
  }));
}
