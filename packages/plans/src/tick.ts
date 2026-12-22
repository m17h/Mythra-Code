// Ticking an item (M5.4): one character changes per box, whatever the file's line endings or
// encoding marks are, and the patch that shows it.
import type { Plan, PlanItem } from "./types.ts";

/** Lines shown around a change in the patch. */
const AROUND = 1;

/** Every open item nested in `item`, at any depth. */
export function openWithin(plan: Plan, item: PlanItem): PlanItem[] {
  const inside = new Set([plan.items.indexOf(item)]);
  // An item always comes after the one it's nested in.
  return plan.items.filter((i, at) => {
    if (i.parent === null || !inside.has(i.parent)) return false;
    inside.add(at);
    return !i.checked;
  });
}

/** The source with these boxes ticked. The items must come from this very source. */
export function tickItems(source: string, items: readonly PlanItem[]): string {
  let out = source;
  for (const { mark, line } of items) {
    if (source.slice(mark - 1, mark + 2) !== "[ ]") throw new Error(`Line ${line} isn't open`);
    out = `${out.slice(0, mark)}x${out.slice(mark + 1)}`;
  }
  return out;
}

/** That change as a unified diff. */
export function tickPatch(path: string, source: string, items: readonly PlanItem[]): string {
  const before = linesOf(source);
  const after = linesOf(tickItems(source, items));
  const hunks: { from: number; to: number }[] = [];
  for (const at of items.map((i) => i.line - 1).sort((a, b) => a - b)) {
    const to = Math.min(before.length - 1, at + AROUND);
    const last = hunks.at(-1);
    if (last && at - AROUND <= last.to + 1) last.to = to;
    else hunks.push({ from: Math.max(0, at - AROUND), to });
  }
  const shown = hunks.flatMap(({ from, to }) => {
    const range = `${from + 1},${to - from + 1}`;
    const lines = before.slice(from, to + 1).flatMap((line, i) => {
      const now = after[from + i];
      return now === line ? [` ${line}`] : [`-${line}`, `+${now}`];
    });
    return [`@@ -${range} +${range} @@`, ...lines];
  });
  return [`--- a/${path}`, `+++ b/${path}`, ...shown, ""].join("\n");
}

function linesOf(source: string): string[] {
  const lines = source.split(/\r\n|\n|\r/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}
