// What undo and redo notices say in the timeline.
import type { OperationKind } from "@mythra/git";
import type { Turn } from "@mythra/protocol";

const QUOTE_MAX = 60;

/** The turn's message, first line, shortened at a word where it can be: how the timeline names a turn. */
export function quoteOf(turn: Pick<Turn, "input">): string {
  const line = turn.input.text.trim().split(/\r?\n/, 1)[0] ?? "";
  if (!line) return "this turn";
  if (line.length <= QUOTE_MAX) return `“${line}”`;
  const cut = line.slice(0, QUOTE_MAX - 1);
  const space = cut.lastIndexOf(" ");
  const text = (space > QUOTE_MAX / 2 ? cut.slice(0, space) : cut).trimEnd().replace(/[.,;:]$/, "");
  return `“${text}…”`;
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export const undoWords = {
  running: (q: string) => `Undoing ${q}…`,
  done(
    q: string,
    o: { files: number; later: number; kept: number; calledOff: OperationKind | null },
  ): string {
    const later = o.later > 0 ? ` and the ${count(o.later, "turn")} after it` : "";
    const kept =
      o.kept > 0
        ? ` ${count(o.kept, "other changed file")} stayed as ${o.kept === 1 ? "it was" : "they were"}.`
        : "";
    const off = o.calledOff ? ` The unfinished ${o.calledOff} was canceled too.` : "";
    return `Undid ${q}${later}: ${count(o.files, "file")} changed back.${off}${kept}`;
  },
  failed: (q: string, why: string) => `Undo of ${q} didn't change anything: ${why}`,
  partial: (q: string, why: string) =>
    `Undo of ${q} stopped partway (${why}). Redo puts the files back as they were before it.`,
  interrupted: (q: string) =>
    `Undo of ${q} was cut short when Mythra stopped. Redo puts the files back as they were before it.`,
  redone: (q: string, files: number) =>
    files > 0
      ? `Redid ${q}: ${count(files, "file")} put back as they were before the undo.`
      : `Redid ${q}: the files were already as they were before the undo.`,
};
